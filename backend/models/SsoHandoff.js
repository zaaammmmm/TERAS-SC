import mongoose from 'mongoose';

const SsoHandoffSchema = new mongoose.Schema({
  jti: { type: String, required: true },
  kind: { type: String, enum: ['handoff', 'logout'], default: 'handoff', required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

SsoHandoffSchema.index({ jti: 1, kind: 1 }, { unique: true });

export default mongoose.models.SsoHandoff ||
  mongoose.model('SsoHandoff', SsoHandoffSchema);
