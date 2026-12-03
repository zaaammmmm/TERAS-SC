import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const UserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  // SSO-created users do not have a local password. Existing local admin/petugas remain supported.
  password: { type: String, required: false },
  role: { type: String, enum: ['admin', 'user'], default: 'user' },
  name: { type: String, required: true },
  mysukaUserId: { type: String },
  authSource: { type: String, enum: ['local', 'mysuka'], default: 'local' },
  localLoginAllowed: { type: Boolean, default: false },
  nim: { type: String },
  avatarUrl: { type: String },
  // Legacy fields kept nullable for backward-compatible additive migration.
  apiToken: { type: String, unique: true, sparse: true },
  ssoId: { type: String, unique: true, sparse: true },
}, { timestamps: true });

UserSchema.index(
  { mysukaUserId: 1 },
  {
    unique: true,
    partialFilterExpression: { mysukaUserId: { $type: 'string' } },
  }
);

// Hash password before saving
UserSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  if (typeof this.password !== 'string' || !this.password) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// Method to compare password
UserSchema.methods.matchPassword = async function(enteredPassword) {
  if (typeof enteredPassword !== 'string' || !this.password) return false;
  return await bcrypt.compare(enteredPassword, this.password);
};

export default mongoose.models.User || mongoose.model('User', UserSchema);
