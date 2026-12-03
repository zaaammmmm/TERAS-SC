import dotenv from 'dotenv';
import mongoose from 'mongoose';
import AuditLog from '../models/AuditLog.js';
import Session from '../models/Session.js';
import SsoHandoff from '../models/SsoHandoff.js';
import SsoTransaction from '../models/SsoTransaction.js';
import User from '../models/User.js';

export async function up() {
  await Promise.all([
    User.syncIndexes(),
    Session.syncIndexes(),
    SsoTransaction.syncIndexes(),
    SsoHandoff.syncIndexes(),
    AuditLog.syncIndexes(),
  ]);

  // Categorize existing operational admins vs primary users without removing any records.
  const adminResult = await User.updateMany(
    { role: 'admin', authSource: { $exists: false } },
    { $set: { authSource: 'local', localLoginAllowed: true } }
  );

  const userResult = await User.updateMany(
    { role: { $ne: 'admin' }, authSource: { $exists: false } },
    { $set: { authSource: 'local', localLoginAllowed: false } }
  );

  // Migrate legacy ssoId field to mysukaUserId only when unique and non-conflicting.
  let migratedSsoCount = 0;
  let skippedConflicts = 0;
  const legacyUsers = await User.find({
    ssoId: { $type: 'string', $ne: '' },
    mysukaUserId: { $exists: false },
  });

  for (const legacyUser of legacyUsers) {
    const duplicate = await User.findOne({
      _id: { $ne: legacyUser._id },
      $or: [{ mysukaUserId: legacyUser.ssoId }, { ssoId: legacyUser.ssoId }],
    });
    if (duplicate) {
      skippedConflicts += 1;
      await AuditLog.create({
        event: 'migration_sso_conflict',
        userId: legacyUser._id,
        mysukaSub: legacyUser.ssoId,
        status: 'conflict',
        reason: 'Duplicate ssoId skipped during migration; manual admin reconciliation required.',
      });
      continue;
    }

    legacyUser.mysukaUserId = legacyUser.ssoId;
    legacyUser.authSource = 'mysuka';
    legacyUser.localLoginAllowed = false;
    await legacyUser.save();
    migratedSsoCount += 1;
  }

  return {
    adminsUpdated: adminResult.modifiedCount || 0,
    usersUpdated: userResult.modifiedCount || 0,
    migratedSsoCount,
    skippedConflicts,
  };
}

export async function down() {
  const result = await User.updateMany(
    {},
    { $unset: { mysukaUserId: '', authSource: '', localLoginAllowed: '', nim: '', avatarUrl: '' } }
  );

  try {
    await User.collection.dropIndex('mysukaUserId_1');
  } catch (error) {
    if (error?.codeName !== 'IndexNotFound') {
      throw error;
    }
  }

  return {
    usersReverted: result.modifiedCount || 0,
  };
}

const isCli = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isCli) {
  dotenv.config();
  const direction = process.argv.includes('--down') ? 'down' : 'up';
  mongoose
    .connect(process.env.MONGODB_URI)
    .then(async () => {
      const summary = direction === 'down' ? await down() : await up();
      console.log(`Migration (${direction}) complete:`, summary);
      process.exit(0);
    })
    .catch((error) => {
      console.error(`Migration (${direction}) failed:`, error.message);
      process.exit(1);
    });
}
