import { afterEach, describe, expect, it } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { errorMessage } from '../../src/api/error-message.js';
import { setLocale } from '../../src/i18n/locale.js';

describe('errorMessage', () => {
  afterEach(() => setLocale('es'));

  it('returns a fixed Spanish message for a rate_limited error, regardless of the server text', () => {
    const error = new ApiClientError(429, 'rate_limited', 'too many requests');
    expect(errorMessage(error)).toBe('Demasiados intentos. Probá de nuevo en un momento.');
  });

  it('returns a fixed Spanish message for a not_found error, regardless of the server text', () => {
    const error = new ApiClientError(404, 'not_found', 'no row');
    expect(errorMessage(error)).toBe('No encontramos lo que buscabas.');
  });

  it('translates a known refusal into its own sentence, in the current locale', () => {
    const error = new ApiClientError(409, 'conflict', 'a project with this slug already exists');
    expect(errorMessage(error)).toBe('Ya existe un proyecto con ese slug.');
    setLocale('en');
    expect(errorMessage(error)).toBe('A project with that slug already exists.');
  });

  it('keeps the server detail inside a translated sentence only where it names what is wrong', () => {
    setLocale('en');
    const conflict = new ApiClientError(409, 'conflict', 'PRD-001 is at version 3');
    expect(errorMessage(conflict)).toBe("This couldn't be completed because it conflicts with the current state. Details: PRD-001 is at version 3");
    expect(errorMessage(new ApiClientError(403, 'forbidden', 'forbidden'))).toBe("You don't have permission to do this.");
    expect(errorMessage(new ApiClientError(502, 'unknown', 'request to /x failed'))).toBe('Something went wrong. Please try again.');
  });

  it('falls back to a generic message for a non-ApiClientError', () => {
    expect(errorMessage(new Error('network down'))).toBe('Ocurrió un error inesperado. Probá de nuevo.');
    expect(errorMessage('not even an error')).toBe('Ocurrió un error inesperado. Probá de nuevo.');
  });
});
