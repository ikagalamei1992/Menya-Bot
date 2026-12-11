const jwt = require("jsonwebtoken");
const config = require("../config");
const bearerToken = require("./bearer-token");

function sign(user) {
  if (!config.jwtSecret || config.jwtSecret.length < 32) {
    throw new Error("JWT_SECRET is not securely configured.");
  }

  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    {
      expiresIn: "7d",
      issuer: "MENYA",
      audience: "MENYA-dashboard"
    }
  );
}

function requireAuth(req, res, next) {
  const token = bearerToken(req.headers.authorization);

  try {
    if (!token || !config.jwtSecret) {
      throw new Error("Missing token");
    }

    req.user = jwt.verify(token, config.jwtSecret, {
      issuer: "MENYA",
      audience: "MENYA-dashboard"
    });

    next();
  } catch {
    res.status(401).json({ error: "Please sign in again." });
  }
}

module.exports = { sign, requireAuth };
