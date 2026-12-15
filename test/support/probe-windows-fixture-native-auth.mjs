// Retired marker-only probe. It lacked native job/ETW lifecycle and a full
// independently observed clean post-exit window. Never launch from this path.
// A reviewed native collector must supply actual observations to the pure
// process-evidence-producer; neither a synthetic fixture nor a marker proves it.
throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: legacy marker-only probe retired; actual native collector required before browser launch');
