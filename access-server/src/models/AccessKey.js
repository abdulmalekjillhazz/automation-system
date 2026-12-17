import mongoose from "mongoose";

const accessKeySchema = new mongoose.Schema(
  {
    accessKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    clientName: {
      type: String,
      required: true,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    blockMessage: {
      type: String,
      default: "Access paused. Please contact the developer to reactivate.",
    },
    maxWorkers: {
      type: Number,
      default: 2,
      min: 1,
      max: 10,
    },
    sessionLimitHours: {
      type: Number,
      default: 2,
      min: 0.1,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

export const AccessKey = mongoose.model("AccessKey", accessKeySchema);
