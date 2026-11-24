import { randomInt } from 'node:crypto';
export const generateCustomerToken = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'CUST-' + Array.from({ length: 8 }, () => chars[randomInt(chars.length)]).join('');
};
