// www.fninter.net is not an address of the site. Anything asked of it is sent on to the same
// page at fninter.net, and nothing else happens here: no files, no storage, no logging.
export default {
  fetch(request) {
    const to = new URL(request.url);
    to.protocol = 'https:';
    to.hostname = 'fninter.net';
    to.port = '';
    to.username = '';
    to.password = '';
    return new Response(null, {
      status: 301,
      headers: {
        Location: to.toString(),
        'Strict-Transport-Security': 'max-age=31536000',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
};
