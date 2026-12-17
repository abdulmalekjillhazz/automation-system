function getTimestamp() {
  return new Date().toLocaleTimeString("en-US", {
    hour12: true,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export const logger = {
  info(message) {
    console.log(`[${getTimestamp()}] [INFO] ${message}`);
  },
  success(message) {
    console.log(`[${getTimestamp()}] [READY] ${message}`);
  },
  warn(message) {
    console.warn(`[${getTimestamp()}] [WARN] ${message}`);
  },
  error(message) {
    console.error(`[${getTimestamp()}] [ERROR] ${message}`);
  },
  channel(workerId, message) {
    console.log(`[${getTimestamp()}] [Channel ${workerId}] ${message}`);
  },
};
