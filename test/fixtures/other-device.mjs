// A device the owner signed in, for tests that call from another computer. A request from anywhere but this
// computer needs a token, so a test of a route's own rule has to get past that first: these headers do, with every
// scope unless a test asks for fewer. Synthetic, like everything else here.

/** Whether a request's headers make it one from another computer, as Tailscale Serve marks them. */
export const fromElsewhere = headers => ['host', 'x-forwarded-for', 'x-forwarded-host', 'tailscale-user-login'].some(name => name in headers);

export const ALL_SCOPES = ['library.read', 'library.write', 'agent', 'agent.approve'];

/** The header a signed-in device sends. Spread it into a request made from the tailnet. */
export async function otherDevice(service, scopes = ALL_SCOPES) {
  // A test library with nowhere to keep keys yet gets plain files, as `plainLibrary` gives one. The store is the
  // service's own, reached directly because only a test may make this choice for a library.
  if (service.credentialMode() === 'new') service.credentials.usePrivateFiles();
  const { accessToken } = await service.devices().signIn({ name: 'Another computer', clientId: 'fn-internet-cli', scopes });
  return { authorization: `Bearer ${accessToken}` };
}
