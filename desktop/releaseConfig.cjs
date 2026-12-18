function releaseSettings(env = process.env) {
  const feed = typeof env.SPOKE_UPDATE_FEED === 'string' ? env.SPOKE_UPDATE_FEED.trim() : '';
  const publisher = typeof env.SPOKE_PUBLISHER === 'string' ? env.SPOKE_PUBLISHER.trim() : '';
  if (!feed && !publisher) return { signed: false, feed: null, publisher: null };
  if (!feed || !publisher) throw new Error('Signed builds require both SPOKE_UPDATE_FEED and SPOKE_PUBLISHER.');
  if (/\s/.test(feed)) throw new Error('Update feed must not contain whitespace.');
  if (publisher.length > 200 || /[\u0000-\u001f\u007f]/.test(publisher)) throw new Error('Certificate publisher is not valid.');
  let url;
  try {
    url = new URL(feed);
  } catch {
    throw new Error('Update feed must be a valid HTTPS URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname) {
    throw new Error('Signed builds require a public HTTPS update feed and certificate publisher.');
  }
  return { signed: true, feed: url.href, publisher };
}

function buildConfig(base, env = process.env) {
  const config = structuredClone(base);
  const settings = releaseSettings(env);
  if (!settings.signed) return config;
  config.forceCodeSigning = true;
  config.files = [...config.files.filter(file => file !== 'updates.cjs'), 'updates.cjs'];
  config.win = { ...config.win, publisherName: settings.publisher, verifyUpdateCodeSignature: true };
  config.publish = { provider: 'generic', url: settings.feed };
  return config;
}

module.exports = { releaseSettings, buildConfig };
