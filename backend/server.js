// backend/server.js
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import mongoose from "mongoose";

// Import models to register them
import "./models/AuditLog.js";
import "./models/Booking.js";
import "./models/Room.js";
import "./models/Session.js";
import "./models/SsoHandoff.js";
import "./models/SsoTransaction.js";
import "./models/User.js";

// Routes
import authRoutes from "./routes/auth.js";
import bookingRoutes from "./routes/bookings.js";
import roomRoutes from "./routes/rooms.js";

// Import the connectDB function from the db.js file
import { connectDB } from "./config/db.js";
import { getAllowedOrigins } from "./utils/sso.js";

dotenv.config();

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 5000;

// CORS configuration
const allowedOrigins = getAllowedOrigins();

const corsOptions = {
  origin(origin, callback) {
    // Requests without Origin (curl/server-to-server) are allowed.
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS blocked origin: ${origin}`));
    }
  },
  credentials: true,
  allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token", "X-Background-Check"],
};

// Middleware
app.use(cors(corsOptions));
app.use(express.json());

// Ensure MongoDB is connected before handling API requests
app.use(async (req, res, next) => {
  if (process.env.NODE_ENV === "test" && !process.env.MONGODB_URI) {
    return next();
  }
  try {
    await connectDB();
    next();
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);

    return res.status(503).json({
      message: "Database service temporarily unavailable",
    });
  }
});

app.use("/auth", authRoutes);
app.use("/rooms", roomRoutes);
app.use("/bookings", bookingRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/rooms", roomRoutes);
app.use("/api/bookings", bookingRoutes);

app.use("/", (req, res) => {
  res.json("req dari" + req.path);
});

if (!process.env.VERCEL && process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

export default app;
