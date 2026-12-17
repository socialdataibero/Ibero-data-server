import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddMemberByEmailDto } from './add-member-by-email.dto.js';

describe('AddMemberByEmailDto', () => {
  const invalidFields = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(AddMemberByEmailDto, body))).map((error) => error.property);

  it('takes an email and a role, and trims the email', async () => {
    const body = { email: ' ana@example.com ', role: 'EDITOR' };
    expect(await invalidFields(body)).toEqual([]);
    expect(plainToInstance(AddMemberByEmailDto, body).email).toBe('ana@example.com');
  });

  it('asks the temporary password for the same strength as any new account', async () => {
    const person = { email: 'ana@example.com', role: 'MEMBER', fullName: 'Ana' };
    expect(await invalidFields({ ...person, password: 'Longphrase123' })).toEqual([]);
    for (const password of ['Short1', 'onlyletterslong', 'password123']) {
      expect(await invalidFields({ ...person, password }), password).toEqual(['password']);
    }
  });

  it('rejects an invalid email, role or name', async () => {
    expect(await invalidFields({ email: 'ana', role: 'OWNER', fullName: '  ' })).toEqual(['email', 'role', 'fullName']);
  });
});
