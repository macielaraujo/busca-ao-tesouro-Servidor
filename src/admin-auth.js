import { timingSafeEqual } from "node:crypto";

export function requireAdminToken(request, response, next) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return response.status(503).json({ error: "ADMIN_TOKEN not configured" });

  const provided = request.get("X-Admin-Token");
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided ?? "");
  if (expectedBytes.length !== providedBytes.length || !timingSafeEqual(expectedBytes, providedBytes)) {
    return response.status(401).json({ error: "Unauthorized" });
  }
  next();
}
