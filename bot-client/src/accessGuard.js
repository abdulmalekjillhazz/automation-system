import { logger } from "./logger.js";

export class AccessRevokedError extends Error {
  constructor(message) {
    super(message);
    this.name = "AccessRevokedError";
  }
}

export async function verifyAccess(config, { timeoutMs = 25000 } = {}) {
  if (!config.requireAccessServer) {
    logger.warn("Access server verification is disabled in config.json (local dev mode).");
    return {
      valid: true,
      clientName: "Local Dev",
      maxWorkers: config.workers,
      sessionLimitHours: config.sessionLimitHours,
    };
  }

  if (!config.accessServerUrl || !config.accessKey) {
    throw new AccessRevokedError(
      'config.json: "accessServerUrl" and "accessKey" are required when requireAccessServer is true.'
    );
  }

  const endpoint = `${config.accessServerUrl}/api/access/verify`;
  let response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessKey: config.accessKey }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`Unable to reach access server (${endpoint}): ${err.message}`);
  }

  const data = await response.json().catch(() => ({}));

  if (response.status === 401 || response.status === 403 || data.valid === false) {
    throw new AccessRevokedError(data.message || `Access denied (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(`Access server temporary error (HTTP ${response.status}).`);
  }

  return {
    valid: true,
    clientName: data.clientName || "Authorized Client",
    maxWorkers: Number(data.maxWorkers) || config.workers,
    sessionLimitHours: Number(data.sessionLimitHours) || config.sessionLimitHours,
    expiresAt: data.expiresAt || null,
  };
}

export function startAccessHeartbeat(config, onRevoked, { maxTransientFailures = 3 } = {}) {
  if (!config.requireAccessServer) return null;

  let consecutiveNetworkFailures = 0;

  const timer = setInterval(async () => {
    try {
      await verifyAccess(config, { timeoutMs: 15000 });
      consecutiveNetworkFailures = 0;
    } catch (err) {
      if (err instanceof AccessRevokedError) {
        logger.error(`Access REVOKED immediately: ${err.message}`);
        clearInterval(timer);
        await onRevoked(err.message);
        return;
      }

      consecutiveNetworkFailures += 1;
      logger.warn(
        `Access server unreachable (${consecutiveNetworkFailures}/${maxTransientFailures}): ${err.message}`
      );

      if (consecutiveNetworkFailures >= maxTransientFailures) {
        clearInterval(timer);
        await onRevoked(
          `Lost connection to access server after ${maxTransientFailures} consecutive attempts.`
        );
      }
    }
  }, config.heartbeatIntervalMs);

  return timer;
}
