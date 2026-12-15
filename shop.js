'use strict';
// Skin shop removed in v1.6.23 (Alex's request). This stub replaces the
// old shop module on update; server.js no longer loads it and /api/skins
// is gone. Kept only so auto-update overwrites the old file on disk.
module.exports = () => (req, res) => { res.writeHead(404); res.end(); };
