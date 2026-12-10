// Entry point of the hosted verification page (index.html).
import { createVerificationPage } from './page';

const page = createVerificationPage({
  // Same origin by default, so the page works on any device that can open the link.
  apiUrl: (import.meta.env.VITE_KYC_API_URL as string | undefined) || '/api/v1',
  returnUrl: (import.meta.env.VITE_KYC_RETURN_URL as string | undefined) || undefined,
});

// A different link pasted into the same tab only changes the part after "#".
window.addEventListener('hashchange', () => window.location.reload());

void page.start();
