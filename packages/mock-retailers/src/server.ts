import { createMockRetailerApp } from './app.js';

const PORT = Number(process.env.MOCK_RETAILER_PORT ?? 4310);
const { app } = createMockRetailerApp();

app.listen(PORT, '127.0.0.1', () => {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ msg: 'mock retailer PokéMall listening', url: `http://127.0.0.1:${PORT}` }));
});
