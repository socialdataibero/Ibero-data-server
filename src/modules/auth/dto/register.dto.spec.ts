import { validate } from 'class-validator';
import { RegisterDto } from './register.dto.js';

describe('RegisterDto', () => {
  it.each([
    ['invalid', 'Strongpass12'], ['user@example.com', '12345678'],
    ['user@example.com', 'abcdefghij'], ['user@example.com', 'password123'],
  ])('rejects invalid registration %s', async (email, password) => {
    const dto = Object.assign(new RegisterDto(), { email, password, fullName: 'Test User' });
    expect(await validate(dto)).not.toHaveLength(0);
  });
  it('accepts a valid email and strong password', async () => {
    expect(await validate(Object.assign(new RegisterDto(), { email: 'user@example.com', password: 'Longphrase123', fullName: 'Test User' }))).toHaveLength(0);
  });
});
