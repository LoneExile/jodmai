/** Made-up settings for the stand-in, on reserved names. */
const PORT = 3321;

export const STAND_IN = {
  LOOP_STAND_IN: '1',
  LOOP_ME: 'me@loop.example.org',
  LOOP_PEER: 'peer@loop.example.org',
  LOOP_BCC: 'bcc@loop.example.org',
  LOOP_BOUNCE: 'bounce@loop.example.org',
  LOOP_DEFER: 'defer@loop.example.org',
  MAIL_ACCOUNT_ID: 'stand-in',
  MAIL_API_URL: `http://127.0.0.1:${PORT}`,
  MAIL_SEND_TOKEN: 'stand-in-app-token',
  MAIL_BUCKET: 'loop',
  MAIL_ENDPOINT: `http://127.0.0.1:${PORT}`,
  MAIL_ACCESS_KEY_ID: 'stand-in',
  MAIL_SECRET_ACCESS_KEY: 'stand-in-secret',
  LOOP_PEER_SEND_TOKEN: 'stand-in-peer-token',
  LOOP_PEER_BUCKET: 'loop',
  LOOP_PEER_ENDPOINT: `http://127.0.0.1:${PORT}`,
  LOOP_PEER_ACCESS_KEY_ID: 'stand-in',
  LOOP_PEER_SECRET_ACCESS_KEY: 'stand-in-secret',
  LOOP_PEER_PREFIX: 'peer/',
  LOOP_EVENTS: '1',
  LOOP_WAIT_MINUTES: '1.5',
  LOOP_RETRY_MINUTES: '0.1',
};
