# Santhari Ayurveda Backend API (`staging_santharisingh_backend`)

Production NestJS + Prisma + MongoDB Atlas backend for Santhari Ayurveda single-product storefront (`Yakrit Medh Mukti Tablets`), Razorpay Magic Checkout, COD orders, and Admin CMS/Transactions.

## Setup & Deployment

1. Install dependencies:
   ```bash
   npm install
   npx prisma generate
   ```
2. Configure environment variables:
   - Copy `.env.example` or `.env.staging.example` to `.env` and fill your secrets (`MONGO_URI`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, etc.).
   - Default port is `9008` (`PORT=9008`).
3. Build and run:
   ```bash
   npm run build
   npm run start:prod
   ```

## Staging / Production Origins

- Frontend origin allowed by default: `https://yakritmedh.santharisingh.com`, `https://santharisingh.com`, plus any comma-separated URLs in `FRONTEND_URL`.
- Razorpay Magic Checkout & Payment Status APIs:
  - `POST /api/payments/razorpay/magic/initiate`
  - `POST /api/payments/razorpay/magic/verify`
  - `POST /api/payments/razorpay/magic/fail`
  - `POST /api/payments/razorpay/magic/shipping-info`
  - `POST /api/payments/razorpay/magic/promotions`
  - `POST /api/payments/razorpay/magic/apply-promotion`
  - `POST /api/payments/razorpay/magic/abandoned`
  - `GET /api/payments/status/:orderId`

## Verification

```bash
npx tsc --noEmit
npm test
npm run build
```
