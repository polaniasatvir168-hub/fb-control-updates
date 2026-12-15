'use strict';
// Console password removed in v1.6.22 (Alex's request): opening the console
// goes straight in, no unlock page. This stub stays so auto-update
// overwrites the old password check on existing installs; server.js no
// longer loads it. License-card authorization is unaffected.
module.exports = function createDashboardAuth() {
  return async function authenticate() { return false; };
};
