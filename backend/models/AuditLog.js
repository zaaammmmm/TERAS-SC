import mongoose from 'mongoose';

const AuditLogSchema = new mongoose.Schema({
  event: { type: String, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  mysukaSub: { type: String },
  authSource: { type: String, enum: ['local', 'mysuka'] },
  status: { type: String, enum: ['success', 'failure', 'conflict'], required: true },
  reason: { type: String },
  ipHash: { type: String },
  createdAt: { type: Date, default: Date.now, index: true },
});

export default mongoose.models.AuditLog || mongoose.model('AuditLog', AuditLogSchema);
