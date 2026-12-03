import mongoose from 'mongoose';

const SessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  authSource: { type: String, enum: ['local', 'mysuka'], required: true },
  mysukaSub: { type: String, index: true },
  mysukaSid: { type: String, index: true },
  expiresAt: { type: Date, required: true },
  idleExpiresAt: { type: Date, required: true },
  lastActivityAt: { type: Date, default: Date.now },
  lastCentralCheckAt: { type: Date, default: Date.now },
  revokedAt: { type: Date, default: null },
  revokedReason: { type: String },
}, { timestamps: true });

// Keep expired sessions briefly for auditability before MongoDB TTL cleanup.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86400 });
SessionSchema.index({ authSource: 1, mysukaSub: 1, revokedAt: 1 });
SessionSchema.index({ authSource: 1, mysukaSid: 1, revokedAt: 1 });

export default mongoose.models.Session || mongoose.model('Session', SessionSchema);
