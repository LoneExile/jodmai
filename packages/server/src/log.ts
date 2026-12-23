/** Operational messages only: no mail content, addresses of others or secrets. */
export type Log = {
  info(message: string): void;
  error(message: string): void;
};

export const consoleLog: Log = {
  info: (message) => console.log(message),
  error: (message) => console.error(message),
};
