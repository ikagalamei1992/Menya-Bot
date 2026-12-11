function bearerToken(header) {
  if (typeof header !== "string") return null;

  const match = /^Bearer\s+(\S+)$/i.exec(header);

  return match ? match[1] : null;
}

module.exports = bearerToken;
