import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import * as cookieParser from 'cookie-parser';
import * as path from 'path';
import * as fs from 'fs';
import { AppModule } from './app.module';
import { GlobalHttpExceptionFilter } from './common/filters/http-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  // Trust reverse proxy headers (Nginx / Cloudflare on apiyakritmedh.santharisingh.com)
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cookieParser());

  const envOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const builtInOrigins = [
    'https://yakritmedh.santharisingh.com',
    'https://www.yakritmedh.santharisingh.com',
    'https://santharisingh.com',
    'https://www.santharisingh.com',
    ...(process.env.NODE_ENV !== 'production'
      ? ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173']
      : []),
  ];

  const allowedOriginSet = new Set<string>([...envOrigins, ...builtInOrigins]);

  app.enableCors({
    origin: (origin, callback) => {
      // Allow server-to-server requests, health probes, and browser form POST callbacks with no Origin header
      if (!origin) return callback(null, true);
      const normalized = origin.trim().replace(/\/+$/, '');
      if (allowedOriginSet.has(normalized)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin not allowed by CORS: ${normalized}`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-cart-session',
      'idempotency-key',
      'x-order-token',
    ],
  });

  const uploadDir = path.resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  app.useStaticAssets(uploadDir, { prefix: '/uploads/' });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new GlobalHttpExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('HIMALIBUTI — Brahmi Capsules E-Commerce API')
    .setDescription(
      'Production REST API for single-product storefront, cart, checkout, server-verified Razorpay Magic Checkout & COD payments, Shiprocket dispatch, SMTP emails, MongoDB Atlas & Admin CMS.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = Number(process.env.PORT || 9008);
  await app.listen(port);
  console.log(`HIMALIBUTI API listening on http://localhost:${port}/api (Swagger: /api/docs)`);
}

bootstrap();
