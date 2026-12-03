import mongoose from 'mongoose';

const SsoTransactionSchema = new mongoose.Schema({
  stateHash: { type: String, required: true, unique: true },
  browserBindingHash: { type: String, required: true },
  codeVerifier: { type: String, required: true },
  redirectUri: { type: String, required: true },
  usedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

export default mongoose.models.SsoTransaction ||
  mongoose.model('SsoTransaction', SsoTransactionSchema);
