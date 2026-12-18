# Santhari Ayurveda Backend API (`staging_santharisingh_backend`)

Production NestJS + Prisma + MongoDB Atlas backend for Santhari Ayurveda single-product storefront (`Yakrit Medh Mukti Tablets`), CCAvenue Non-Seamless Hosted Checkout, and Admin CMS/Transactions.

## Setup & Deployment

1. Install dependencies:
   ```bash
   npm install
   npx prisma generate
   ```
2. Configure environment variables:
   - Copy `.env.example` or `.env.staging.example` to `.env` and fill your secrets (`MONGO_URI`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `CCAVENUE_MERCHANT_ID`, `CCAVENUE_ACCESS_CODE`, `CCAVENUE_WORKING_KEY`, etc.).
   - Default port is `9008` (`PORT=9008`).
3. Build and run:
   ```bash
   npm run build
   npm run start:prod
   ```

## Staging / Production Origins

- Frontend origin allowed by default: `https://yakritmedh.santharisingh.com`, `https://santharisingh.com`, plus any comma-separated URLs in `FRONTEND_URL`.
- CCAvenue callbacks:
  - `POST /api/payments/ccavenue/initiate`
  - `POST /api/payments/ccavenue/callback`
  - `POST /api/payments/ccavenue/cancel`
  - `GET /api/payments/status/:orderId`
  - `POST /api/admin/payments/:id/reconcile`

## Verification

```bash
npx tsc --noEmit
npm test
npm run build
```
