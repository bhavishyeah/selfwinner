'use strict';
// Supabase service-role client. Storage only: users, sessions and data access
// do not go through Supabase Auth or PostgREST. Never expose this client or its
// key to the browser.
const { createClient } = require('@supabase/supabase-js');
let client = null;
const getSupabase = () => {
  if (!client) {
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
  }
  return client;
};
// A one-off service-role client whose requests are cancelled by `signal` (bounded storage uploads).
const getSupabaseWithSignal = (signal) =>
  createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init = {}) =>
        fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal })
    }
  });
module.exports = { getSupabase, getSupabaseWithSignal };
