import { describe, expect, it, vi } from 'vitest';
import { isValidSlug, readSignupForm, signupProblemMessage, submitSignup, suggestSlug } from './signup';

const FILLED = {
  ownerName: ' Rosa Torres ',
  email: ' Rosa@Example.COM ',
  businessName: 'Heladería La Michoacana',
  slug: 'heladeria-la-michoacana',
  rfc: 'tor850101ab1',
  businessType: 'ice_cream',
};

describe('suggestSlug', () => {
  it('turns the name of a business into a short address without accents, spaces or symbols', () => {
    expect(suggestSlug('Heladería La Michoacana')).toBe('heladeria-la-michoacana');
    expect(suggestSlug('  Ferretería «Torres» & Hijos!! ')).toBe('ferreteria-torres-hijos');
    expect(suggestSlug('¡¡!!')).toBe('');
  });

  it('never passes 40 characters nor ends with a dash', () => {
    const slug = suggestSlug('Una tienda con un nombre larguísimo que no cabe completo');
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
    expect(isValidSlug(slug)).toBe(true);
  });
});

describe('isValidSlug', () => {
  it('takes 3 to 40 lowercase letters, digits and single dashes that are not reserved', () => {
    expect(isValidSlug('ferre-torres')).toBe(true);
    expect(isValidSlug('ab')).toBe(false);
    expect(isValidSlug('-ferre')).toBe(false);
    expect(isValidSlug('ferre--torres')).toBe(false);
    expect(isValidSlug('Ferre')).toBe(false);
    expect(isValidSlug('admin')).toBe(false);
    expect(isValidSlug('a'.repeat(41))).toBe(false);
  });
});

describe('readSignupForm', () => {
  it('trims the fields, lowers the e-mail and raises the RFC', () => {
    expect(readSignupForm(FILLED)).toEqual({
      form: {
        ownerName: 'Rosa Torres',
        email: 'rosa@example.com',
        businessName: 'Heladería La Michoacana',
        slug: 'heladeria-la-michoacana',
        rfc: 'TOR850101AB1',
        businessType: 'ice_cream',
      },
    });
  });

  it('leaves out an empty RFC and refuses a wrong one, a bad e-mail, a bad address and a missing type', () => {
    expect(readSignupForm({ ...FILLED, rfc: '' })).toMatchObject({ form: { rfc: null } });
    expect(readSignupForm({ ...FILLED, rfc: 'XYZ' })).toEqual({ problem: expect.stringContaining('RFC') });
    expect(readSignupForm({ ...FILLED, email: 'rosa' })).toEqual({ problem: expect.stringContaining('correo') });
    expect(readSignupForm({ ...FILLED, slug: 'www' })).toEqual({ problem: expect.stringContaining('dirección') });
    expect(readSignupForm({ ...FILLED, businessType: 'bakery' })).toEqual({ problem: 'Elige el giro de tu negocio.' });
    expect(readSignupForm({ ...FILLED, ownerName: '' })).toEqual({ problem: expect.stringContaining('nombre') });
  });
});

describe('signupProblemMessage', () => {
  it('says each refusal in Spanish and never echoes the core', () => {
    expect(signupProblemMessage('slug_taken')).toContain('dirección');
    expect(signupProblemMessage('account_exists')).toContain('Inicia sesión');
    expect(signupProblemMessage('too_many_attempts')).toBe(signupProblemMessage('rate_limited'));
    expect(signupProblemMessage('anything else')).toContain('No pudimos comunicarnos');
  });
});

describe('submitSignup', () => {
  it('posts the form and the solved challenge with the idempotency key', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ tenantId: 't', slug: 's', replayed: false }), { status: 201 }));
    const read = readSignupForm(FILLED);
    if (!('form' in read)) {
      throw new Error('the form should be valid');
    }

    const result = await submitSignup(new URL('http://core'), 'key-1', read.form, { challenge: 'c', solution: '7' }, fetcher);

    expect(result).toEqual({ ok: true, value: { tenantId: 't', slug: 's', replayed: false } });
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('http://core/public/signup');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('key-1');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init.body))).toMatchObject({ slug: 'heladeria-la-michoacana', challenge: 'c', solution: '7' });
  });

  it('reads the code of a refusal', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 'slug_taken' }), { status: 409 }));
    const read = readSignupForm(FILLED);
    if (!('form' in read)) {
      throw new Error('the form should be valid');
    }

    const result = await submitSignup(new URL('http://core'), 'key-1', read.form, { challenge: 'c', solution: '7' }, fetcher);

    expect(result).toMatchObject({ ok: false, problem: { code: 'slug_taken' } });
  });
});
