/** Provides the shared logging interface for the orders service. */
export const logger = {
  info(message: string) {
    console.info('[orders]', message);
  },
};
