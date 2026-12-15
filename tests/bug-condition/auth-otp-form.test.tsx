// Task 5.10: AuthForm offers signup, OTP entry and resend; the api interceptor only ends real sessions.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const post = vi.fn();
vi.mock('../../services/api', () => ({
  default: {
    get: vi.fn(),
    post: (...args: unknown[]) => post(...args),
    put: vi.fn(),
    delete: vi.fn(),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } }
  }
}));
vi.mock('../../components/CardSwap/CardSwap', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));

import AuthForm from '../../components/AuthForm';

const renderForm = (onLoginSuccess = vi.fn()) =>
  render(
    <MemoryRouter>
      <AuthForm onLoginSuccess={onLoginSuccess} />
    </MemoryRouter>
  );

beforeEach(() => {
  post.mockReset();
  localStorage.clear();
});
afterEach(() => cleanup());

describe('AuthForm signup, OTP entry and resend', () => {
  it('walks signup -> code entry -> resend cooldown -> verify', async () => {
    const onLoginSuccess = vi.fn();
    renderForm(onLoginSuccess);

    fireEvent.click(screen.getByText('Create an account'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Asha' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rd!x' } });
    post.mockResolvedValueOnce({ data: { success: true, message: 'A code has been sent.' } });
    fireEvent.click(screen.getByText('Send verification code'));

    await waitFor(() => expect(screen.getByLabelText('Verification code')).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/otp/send', { name: 'Asha', email: 'asha@example.test', password: 'Passw0rd!x' });
    // Resend is locked while the 60 second cooldown runs.
    const resend = screen.getByText(/Resend code in \d+s/) as HTMLButtonElement;
    expect(resend.disabled).toBe(true);

    post.mockResolvedValueOnce({
      data: { success: true, token: 't', user: { id: 'u1', email: 'asha@example.test', role: 'student' } }
    });
    fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Verify and create account'));
    await waitFor(() => expect(onLoginSuccess).toHaveBeenCalled());
    expect(post).toHaveBeenLastCalledWith('/otp/verify', { email: 'asha@example.test', otp: '123456' });
    expect(localStorage.getItem('token')).toBe('t');
  });

  it('takes the cooldown from a 429 answer and shows the server message', async () => {
    renderForm();
    fireEvent.click(screen.getByText('Create an account'));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rd!x' } });
    post.mockRejectedValueOnce({ response: { status: 429, data: { message: 'Please wait 42 seconds.', retryAfter: 42 } } });
    fireEvent.click(screen.getByText('Send verification code'));
    await waitFor(() => expect(screen.getByText('Please wait 42 seconds.')).toBeTruthy());
  });

  it('shows a login error from the server instead of redirecting', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-pass1' } });
    post.mockRejectedValueOnce({ response: { status: 401, data: { message: 'Invalid credentials' } } });
    fireEvent.click(screen.getByText('Sign in', { selector: 'button[type="submit"]' }));
    await waitFor(() => expect(screen.getByText('Invalid credentials')).toBeTruthy());
  });
});

describe('api interceptor: shouldEndSession', () => {
  it('ends the session only for a 401 on a request that sent a token, outside the sign-in routes', async () => {
    const { shouldEndSession } = await vi.importActual<typeof import('../../services/api')>('../../services/api');
    const err = (status: number, url: string, token: boolean) => ({
      response: { status },
      config: { url, headers: token ? { Authorization: 'Bearer x' } : {} }
    });
    expect(shouldEndSession(err(401, '/notes', true))).toBe(true);
    expect(shouldEndSession(err(401, '/auth/me', true))).toBe(true);
    expect(shouldEndSession(err(401, '/notes', false))).toBe(false);
    expect(shouldEndSession(err(401, '/auth/login', true))).toBe(false);
    expect(shouldEndSession(err(401, '/otp/verify', true))).toBe(false);
    expect(shouldEndSession(err(403, '/notes', true))).toBe(false);
    expect(shouldEndSession(err(500, '/notes', true))).toBe(false);
  });
});
