export type CaptchaResult = 'ok' | 'failed' | 'unavailable';

/** Verifikasi captcha di balik interface supaya tes tidak menyentuh jaringan. */
export interface CaptchaVerifier { verify(token: string | undefined, ip: string): Promise<CaptchaResult> }

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstileVerifier(secret: string, fetchImpl: typeof fetch = fetch): CaptchaVerifier {
  return {
    async verify(token, ip) {
      if (!token || token.length > 2048) return 'failed';
      try {
        const response = await fetchImpl(SITEVERIFY, {
          method: 'POST',
          body: new URLSearchParams({ secret, response: token, remoteip: ip }),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return 'unavailable';
        const body = await response.json() as { success?: boolean };
        return body.success === true ? 'ok' : 'failed';
      } catch {
        return 'unavailable';
      }
    },
  };
}
