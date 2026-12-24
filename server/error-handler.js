/** Turns whatever a route could not handle into a short JSON answer, without a stack trace. */
// Express recognises an error handler by its four parameters.
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const upload = err.name === 'MulterError';
  const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : err.status || err.statusCode || (upload ? 400 : 500);
  if (status >= 500) console.error(`[Server] ${req.method} ${req.path}:`, err);
  if (res.headersSent) return res.destroy();
  let message = err.message;
  if (status === 413) message = 'That is too large.';
  else if (err.type === 'entity.parse.failed') message = 'The request is not valid JSON.';
  else if (status >= 500) message = 'Something went wrong on the server.';
  res.status(status).json({ error: message });
}

module.exports = errorHandler;
