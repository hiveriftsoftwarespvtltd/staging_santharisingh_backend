import 'dotenv/config';
import {
  PrismaClient,
  UserRole,
  ProductStatus,
  MediaType,
  DiscountType,
  ReviewStatus,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding Santhari Ayurveda — Yakrit Medh Mukti Tablets in MongoDB Atlas...');

  const adminEmail = (process.env.ADMIN_EMAIL || 'info@santharisingh.com').toLowerCase().trim();
  const adminPassword = process.env.ADMIN_PASSWORD || '123456';

  const adminPasswordHash = await bcrypt.hash(adminPassword, 12);
  const customerPasswordHash = await bcrypt.hash('Customer@2026!', 12);

  const adminUser = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      passwordHash: adminPasswordHash,
      role: UserRole.SUPER_ADMIN,
      isActive: true,
      deletedAt: null,
      fullName: 'Santhari Ayurveda Admin',
      adminProfile: {
        title: 'Principal Store Administrator',
        permissions: [
          'products:write',
          'orders:write',
          'settings:write',
          'reviews:moderate',
          'coupons:write',
        ],
      },
    },
    create: {
      email: adminEmail,
      passwordHash: adminPasswordHash,
      fullName: 'Santhari Ayurveda Admin',
      phone: '+91 7380983338',
      role: UserRole.SUPER_ADMIN,
      deletedAt: null,
      adminProfile: {
        title: 'Principal Store Administrator',
        permissions: [
          'products:write',
          'orders:write',
          'settings:write',
          'reviews:moderate',
          'coupons:write',
        ],
      },
    },
  });

  const customerUser = await prisma.user.upsert({
    where: { email: 'customer@santhariayurveda.com' },
    update: { passwordHash: customerPasswordHash, deletedAt: null },
    create: {
      email: 'customer@santhariayurveda.com',
      passwordHash: customerPasswordHash,
      fullName: 'Rajesh Kulkarni',
      phone: '+91 9810012345',
      role: UserRole.CUSTOMER,
      deletedAt: null,
    },
  });

  // Archive any previous demo product so Yakrit Medh Mukti Tablets is the active storefront single product
  await prisma.product.updateMany({
    where: { slug: 'himalibuti-brahmi-capsules' },
    data: { status: ProductStatus.ARCHIVED },
  });

  // Store Settings
  await prisma.adminSettings.upsert({
    where: { id: 'default' },
    update: {
      storeName: 'Santhari Ayurveda',
      freeShippingThreshold: 0,
      panIndiaShippingFee: 0,
      codEnabled: true,
      codFee: 0,
      seoDefaults: {
        siteTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
        twitterHandle: '@santhariayurveda',
      },
    },
    create: {
      id: 'default',
      storeName: 'Santhari Ayurveda',
      supportEmail: process.env.MAIL_FROM || 'contact@santharisingh.com',
      indiaOfficeAddress: 'Santhari Ayurveda Pvt. Ltd., India | +91 7380983338',
      nepalUnitAddress: 'GMP Certified Botanical Extraction Unit, India',
      usaOfficeAddress: 'Santhari Global Desk',
      freeShippingThreshold: 0,
      panIndiaShippingFee: 0,
      internationalShippingFee: 1490,
      codEnabled: true,
      codFee: 0,
      razorpayTestMode: process.env.RAZORPAY_TEST_MODE === 'true',
      seoDefaults: {
        siteTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
        twitterHandle: '@santhariayurveda',
      },
    },
  });

  const embeddedImages = [
    {
      id: 'img-0',
      url: '/assets/santhari/oooo.png',
      fallbackUrl: '/assets/santhari/oooo.png',
      posterUrl: null,
      mediaType: MediaType.IMAGE,
      altText:
        'Yakrit Medh Mukti Tablet bottle on natural travertine stone with Ayurvedic herbs and wooden mortar',
      sortOrder: 0,
      isPrimary: true,
    },
    {
      id: 'img-1',
      url: '/assets/santhari/medh.png',
      fallbackUrl: '/assets/santhari/medh.png',
      posterUrl: null,
      mediaType: MediaType.IMAGE,
      altText: 'Yakrit Medh Mukti Tablet surrounded by classical liver herbs and Kutki roots',
      sortOrder: 1,
      isPrimary: false,
    },
    {
      id: 'img-2',
      url: '/assets/santhari/yakrit.png',
      fallbackUrl: '/assets/santhari/yakrit.png',
      posterUrl: null,
      mediaType: MediaType.IMAGE,
      altText: 'Yakrit Medh Mukti Tablet 60-tablets bottle close-up studio view',
      sortOrder: 2,
      isPrimary: false,
    },
    {
      id: 'img-3',
      url: '/assets/santhari/0000000.png',
      fallbackUrl: '/assets/santhari/0000000.png',
      posterUrl: null,
      mediaType: MediaType.IMAGE,
      altText: 'Yakrit Medh Mukti Tablet bottle with dark green herbal tablets',
      sortOrder: 3,
      isPrimary: false,
    },
  ];

  const embeddedContent = {
    announcementText:
      'NABL Lab-Tested Batch YMM-2611-A4 • Free Pan-India Shipping • Cash on Delivery Available',
    promoBannerEnabled: true,
    promoBannerTitle: 'Safe • Batch Verified',
    promoBannerSubtitle: 'NABL Lab-Tested Batch YMM-2611-A4 • Free Shipping & COD',
    promoBannerEndsAt: new Date(Date.now() + 1000 * 60 * 60 * 72),
    originEyebrow: 'यकृत् मेध मुक्ति • Classical Liver & Lipid Care',
    sanskritWord: 'यकृत् मेध मुक्ति',
    botanicalSubtitle: 'Eureka Analytical Services Pvt. Ltd. • NABL TC-7842 • ISO/IEC 17025',
    storyHeadline: 'Recommended Course Duration for Better Results',
    storyHighlight: 'Ayurveda Works Quietly, Day By Day',
    storyPillars: [
      {
        title: 'DAYS 1 – 15',
        subtitle:
          'Digestive Settling: Gentle bitter herbs begin supporting bile flow, helping ease post-meal bloating and afternoon sluggishness.',
      },
      {
        title: 'DAYS 16 – 60',
        subtitle:
          'Metabolic & Liver Balance: Consistent 60-day intake supports healthy fat metabolism, steadier morning energy, and sustained liver comfort.',
      },
      {
        title: 'DAYS 61 – 90',
        subtitle:
          'Deep Cellular Support: Completing a full 90-day cycle helps reinforce long-term metabolic resilience alongside clean daily nutrition.',
      },
    ],
    brandStoryEyebrow: 'BATCH METADATA & COA',
    brandStoryTitle: 'Lab-Verified Batch Certificate of Analysis',
    brandStoryBody:
      'Yakrit Medh Mukti is a classical Ayurvedic tablet formulation designed for adults seeking gentle, daily support for liver wellness, healthy lipid metabolism, and digestive comfort. Prepared using standardized botanical extracts of Kutki, Bhumi Amla, Kalmegh, Punarnava, and Triphala, it works gradually with your body’s natural rhythm rather than relying on harsh stimulants.',
    sourcingDetails:
      'Every batch is independently tested at an NABL & ISO/IEC 17025 accredited laboratory (Eureka Analytical Services Pvt. Ltd., Batch YMM-2611-A4, 14 Nov 2026) for heavy metals, aflatoxins/mycotoxins, and microbial safety.',
    deliveryCommitment: 'Dispatched within 24 hours · GMP Certified Facility',
    panIndiaShipping: 'Free Pan-India Shipping • Cash on Delivery Available',
    intlShipping: 'Tracked international dispatch available at checkout.',
    orderTrackingNote: 'Track live courier dispatch anytime on /track-order.',
    finalCtaEyebrow: 'VERIFIED BATCH YMM-2611-A4',
    finalCtaHeadline: 'Order Yakrit Medh Mukti Tablets',
    finalCtaDescription:
      'Choose a 30, 60, or 90-Day Course backed by NABL & ISO/IEC 17025 lab testing.',
    trustBadges: [
      { label: 'NABL Lab-Tested', detail: 'TC-7842 Accredited' },
      { label: '100% Herbal Actives', detail: 'Kutki, Bhumi Amla & Kalmegh' },
      { label: 'Zero Heavy Metals', detail: 'Lead, Arsenic, Hg & Cd Pass' },
      { label: 'COD Available', detail: 'Free Pan-India Shipping' },
    ],
  };

  const embeddedIngredients = [
    {
      id: 'ing-0',
      name: 'KALMEGH',
      botanicalName: 'Andrographis paniculata',
      source: '/assets/santhari/image1.jpg',
      partUsed: 'Aerial Leaves',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: '1–2 Tablets Twice Daily',
      description: 'Protects liver cells, supports natural detox',
      sortOrder: 0,
    },
    {
      id: 'ing-1',
      name: 'KUTKI',
      botanicalName: 'Picrorhiza kurroa',
      source: '/assets/santhari/image2.jpg',
      partUsed: 'Rhizome',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: '1–2 Tablets Twice Daily',
      description: 'Reduces liver fat, stimulates bile flow',
      sortOrder: 1,
    },
    {
      id: 'ing-2',
      name: 'BHUMYAMALAKI',
      botanicalName: 'Phyllanthus niruri',
      source: '/assets/santhari/image3.jpg',
      partUsed: 'Whole Plant',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: '1–2 Tablets Twice Daily',
      description: 'Slows fatty liver progression naturally',
      sortOrder: 2,
    },
    {
      id: 'ing-3',
      name: 'HARITAKI',
      botanicalName: 'Terminalia chebula',
      source: '/assets/santhari/image4.jpg',
      partUsed: 'Fruit Pericarp',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: '1–2 Tablets Twice Daily',
      description: 'Improves digestion & daily regularity',
      sortOrder: 3,
    },
    {
      id: 'ing-4',
      name: 'GUDUCHI / GILOY',
      botanicalName: 'Tinospora cordifolia',
      source: '/assets/santhari/image5.jpg',
      partUsed: 'Stem',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: '1–2 Tablets Twice Daily',
      description: 'Strengthens liver, calms inflammation',
      sortOrder: 4,
    },
  ];

  const embeddedBenefits = [
    {
      id: 'ben-0',
      stepNumber: '01',
      sanskritTerm: 'यकृत्',
      title: 'Supports Natural Liver Detox',
      description:
        'Bhumi Amla and Kutki help maintain healthy liver enzyme balance and assist gentle daily cleansing without depleting your energy.',
      supportingLabel: '/assets/santhari/benefit_liver_detox.jpg',
      focalX: 0.5,
      focalY: 0.4,
      sortOrder: 0,
    },
    {
      id: 'ben-1',
      stepNumber: '02',
      sanskritTerm: 'मेध',
      title: 'Aids Healthy Fat Metabolism',
      description:
        'Traditionally valued for Medh (lipid) balance, helping your liver process dietary fats more efficiently and reducing post-meal heaviness.',
      supportingLabel: '/assets/santhari/benefit_fat_metabolism.jpg',
      focalX: 0.5,
      focalY: 0.4,
      sortOrder: 1,
    },
    {
      id: 'ben-2',
      stepNumber: '03',
      sanskritTerm: 'अग्नि',
      title: 'Promotes Digestive Lightness',
      description:
        'Kalmegh and Triphala encourage healthy bile secretion, easing occasional bloating, sluggishness, and digestive discomfort.',
      supportingLabel: '/assets/santhari/benefit_digestive_comfort.jpg',
      focalX: 0.5,
      focalY: 0.5,
      sortOrder: 2,
    },
  ];

  // Store the 9 NABL Lab COA parameters directly inside specifications so Admin can manage them!
  const embeddedSpecifications = [
    {
      id: 'spec-0',
      specKey: 'heavy-metals|≤ 10.0 ppm|PASS',
      specLabel: 'Lead (Pb)',
      specValue: '0.18 ppm',
      groupName: 'Heavy Metals',
      sortOrder: 0,
    },
    {
      id: 'spec-1',
      specKey: 'heavy-metals|≤ 3.0 ppm|PASS',
      specLabel: 'Arsenic (As)',
      specValue: 'Not Detected (<0.05 ppm)',
      groupName: 'Heavy Metals',
      sortOrder: 1,
    },
    {
      id: 'spec-2',
      specKey: 'heavy-metals|≤ 1.0 ppm|PASS',
      specLabel: 'Mercury (Hg)',
      specValue: 'Not Detected (<0.02 ppm)',
      groupName: 'Heavy Metals',
      sortOrder: 2,
    },
    {
      id: 'spec-3',
      specKey: 'heavy-metals|≤ 0.3 ppm|PASS',
      specLabel: 'Cadmium (Cd)',
      specValue: 'Not Detected (<0.02 ppm)',
      groupName: 'Heavy Metals',
      sortOrder: 3,
    },
    {
      id: 'spec-4',
      specKey: 'mycotoxins|≤ 20 ppb|PASS',
      specLabel: 'Aflatoxin B1',
      specValue: 'Not Detected (<1.0 ppb)',
      groupName: 'Mycotoxins',
      sortOrder: 4,
    },
    {
      id: 'spec-5',
      specKey: 'mycotoxins|≤ 30 ppb|PASS',
      specLabel: 'Total Aflatoxins (B1+B2+G1+G2)',
      specValue: 'Not Detected (<2.0 ppb)',
      groupName: 'Mycotoxins',
      sortOrder: 5,
    },
    {
      id: 'spec-6',
      specKey: 'microbial|≤ 10⁵ CFU/g|PASS',
      specLabel: 'Total Aerobic Microbial Count',
      specValue: '< 100 CFU/g',
      groupName: 'Microbial',
      sortOrder: 6,
    },
    {
      id: 'spec-7',
      specKey: 'microbial|≤ 10³ CFU/g|PASS',
      specLabel: 'Total Yeast & Mold Count',
      specValue: '< 10 CFU/g',
      groupName: 'Microbial',
      sortOrder: 7,
    },
    {
      id: 'spec-8',
      specKey: 'microbial|Absent / 10g|PASS',
      specLabel: 'Pathogens (E. coli / Salmonella)',
      specValue: 'Absent',
      groupName: 'Microbial',
      sortOrder: 8,
    },
  ];

  const embeddedUsage = {
    eyebrow: 'Yakrit Medh Mukti Uses & Daily Routine',
    headline: 'Consistent Daily Liver Care',
    highlightText: 'Best Paired With Home-Style Meals',
    dailyDosage: '1–2 Tablets — Twice daily, morning & evening',
    recommendedTime: 'After Main Meals — 15–20 minutes post breakfast & dinner',
    waterInstruction: '250 ml Lukewarm Water — Supports gentle herbal absorption',
    steps: [
      {
        step: 'Consistent Daily Liver Care',
        detail:
          'Ideal for adults with sedentary desk routines, late dinners, or occasional heavy meals who want steady, non-habit-forming daily liver support.',
      },
      {
        step: 'Best Paired With Home-Style Meals',
        detail:
          'Combining your daily tablets with light, fiber-rich meals and a 20-minute walk amplifies metabolic comfort over a 60–90 day course.',
      },
    ],
    purityPills: [
      'NABL Lab-Tested',
      '100% Herbal Actives',
      'Zero Heavy Metals',
      'COD Available',
      'GMP Certified Facility',
    ],
    closingQuote: 'Free Pan-India Shipping • Cash on Delivery & UPI Available',
  };

  const embeddedSafety = {
    suitabilityTitle: 'Safety & Usage Advisory',
    suitabilityScenarios: [
      {
        title: 'Consistent Daily Liver Care',
        description:
          'Ideal for adults with sedentary desk routines, late dinners, or occasional heavy meals who want steady, non-habit-forming daily liver support.',
      },
      {
        title: 'Best Paired With Home-Style Meals',
        description:
          'Combining your daily tablets with light, fiber-rich meals and a 20-minute walk amplifies metabolic comfort over a 60–90 day course.',
      },
    ],
    considerations: [
      'Take 1–2 tablets twice daily after meals with 250 ml lukewarm water.',
      'Recommended 60–90 day consistent course for optimal metabolic and liver support.',
    ],
    warnings:
      'Intended for adults 18+ only. An Ayurvedic proprietary formulation, not intended to diagnose, treat, cure, or prevent any disease.',
    contraindications:
      'If you are pregnant, nursing, or taking prescription medication for liver, thyroid, or blood sugar, consult your physician before use.',
    disclaimer:
      'Intended for adults 18+ only. An Ayurvedic proprietary formulation, not intended to diagnose, treat, cure, or prevent any disease. If you are pregnant, nursing, or taking prescription medication for liver, thyroid, or blood sugar, consult your physician before use.',
  };

  const embeddedFaqs = [
    {
      id: 'faq-0',
      category: 'Formulation',
      question: 'What are the key herbs in Yakrit Medh Mukti Tablets?',
      answer:
        'Yakrit Medh Mukti combines standardized botanical extracts of Kutki, Bhumi Amla, Kalmegh, Punarnava, and Triphala to gently support liver detox, fat metabolism, and digestion.',
      sortOrder: 0,
      isPublished: true,
    },
    {
      id: 'faq-1',
      category: 'Course Duration',
      question: 'Why is a 60–90 day course recommended?',
      answer:
        'Classical Ayurvedic formulations work gradually with your body’s natural rhythm. While digestive comfort often begins within Days 1–15, deeper lipid and liver balance builds consistently over Days 16–90.',
      sortOrder: 1,
      isPublished: true,
    },
    {
      id: 'faq-2',
      category: 'Safety & Testing',
      question: 'Is Batch YMM-2611-A4 lab-tested for heavy metals and safety?',
      answer:
        'Yes. Every batch is tested at Eureka Analytical Services Pvt. Ltd. (NABL TC-7842 / ISO/IEC 17025) for Lead, Arsenic, Mercury, Cadmium, Aflatoxins, and microbial parameters.',
      sortOrder: 2,
      isPublished: true,
    },
  ];

  const product = await prisma.product.upsert({
    where: { slug: 'yakrit-medh-mukti-tablets' },
    update: {
      name: 'Yakrit Medh Mukti Tablets',
      subtitle: 'यकृत् मेध मुक्ति • Classical Liver & Lipid Care',
      description:
        'Pure Ayurvedic botanical formulation crafted to support natural liver detoxification, healthy fat metabolism, and everyday digestive lightness—tested in an NABL-accredited lab for heavy metals, mycotoxins, and microbial purity.',
      price: 1049.0,
      compareAtPrice: 1198.0,
      sku: 'SA-YMM-60',
      status: ProductStatus.ACTIVE,
      seoTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
      metaDescription:
        'NABL lab-tested classical Ayurvedic formulation for daily liver detox, lipid metabolism & digestive lightness. Free Pan-India Shipping & COD.',
      ogImageUrl: '/assets/santhari/oooo.png',
      categoryName: 'Liver & Metabolic Care',
      categorySlug: 'liver-metabolic-care',
      highlights: [
        'NABL Lab-Tested',
        '100% Herbal Actives',
        'Zero Heavy Metals',
        'COD Available',
      ],
      deletedAt: null,
      images: embeddedImages,
      content: embeddedContent,
      ingredients: embeddedIngredients,
      benefits: embeddedBenefits,
      specifications: embeddedSpecifications,
      usage: embeddedUsage,
      safetyInformation: embeddedSafety,
      faqs: embeddedFaqs,
    },
    create: {
      name: 'Yakrit Medh Mukti Tablets',
      slug: 'yakrit-medh-mukti-tablets',
      subtitle: 'यकृत् मेध मुक्ति • Classical Liver & Lipid Care',
      description:
        'Pure Ayurvedic botanical formulation crafted to support natural liver detoxification, healthy fat metabolism, and everyday digestive lightness—tested in an NABL-accredited lab for heavy metals, mycotoxins, and microbial purity.',
      highlights: [
        'NABL Lab-Tested',
        '100% Herbal Actives',
        'Zero Heavy Metals',
        'COD Available',
      ],
      price: 1049.0,
      compareAtPrice: 1198.0,
      currency: 'INR',
      sku: 'SA-YMM-60',
      status: ProductStatus.ACTIVE,
      seoTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
      metaDescription:
        'NABL lab-tested classical Ayurvedic formulation for daily liver detox, lipid metabolism & digestive lightness. Free Pan-India Shipping & COD.',
      ogImageUrl: '/assets/santhari/oooo.png',
      categoryName: 'Liver & Metabolic Care',
      categorySlug: 'liver-metabolic-care',
      images: embeddedImages,
      content: embeddedContent,
      ingredients: embeddedIngredients,
      benefits: embeddedBenefits,
      specifications: embeddedSpecifications,
      usage: embeddedUsage,
      safetyInformation: embeddedSafety,
      faqs: embeddedFaqs,
      deletedAt: null,
    },
  });

  // 3 Exact Course Variants
  const courseVariants = [
    {
      sku: 'SA-YMM-30',
      title: '30-Day Starter Course',
      subtitle: '1 Bottle • 60 Tablets • ₹20 / day',
      badgeText: null,
      price: 599.0,
      compareAtPrice: null,
      packCount: 1,
      capsuleCount: 60,
      netWeightGrams: 45,
      isDefault: false,
      sortOrder: 0,
      stockQuantity: 1500,
    },
    {
      sku: 'SA-YMM-60',
      title: '60-Day Recommended Course',
      subtitle: '2 Bottles • 120 Tablets • Save ₹149 (₹17/day)',
      badgeText: 'Better Results',
      price: 1049.0,
      compareAtPrice: 1198.0,
      packCount: 2,
      capsuleCount: 120,
      netWeightGrams: 90,
      isDefault: true,
      sortOrder: 1,
      stockQuantity: 2400,
    },
    {
      sku: 'SA-YMM-90',
      title: '90-Day Complete Course',
      subtitle: '3 Bottles • 180 Tablets • Save ₹398 (₹15/day)',
      badgeText: 'Best Value',
      price: 1399.0,
      compareAtPrice: 1797.0,
      packCount: 3,
      capsuleCount: 180,
      netWeightGrams: 135,
      isDefault: false,
      sortOrder: 2,
      stockQuantity: 1200,
    },
  ];

  for (const v of courseVariants) {
    await prisma.productVariant.upsert({
      where: { sku: v.sku },
      update: {
        productId: product.id,
        title: v.title,
        subtitle: v.subtitle,
        badgeText: v.badgeText,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        packCount: v.packCount,
        capsuleCount: v.capsuleCount,
        netWeightGrams: v.netWeightGrams,
        isDefault: v.isDefault,
        sortOrder: v.sortOrder,
        isActive: true,
      },
      create: {
        productId: product.id,
        title: v.title,
        subtitle: v.subtitle,
        badgeText: v.badgeText,
        sku: v.sku,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        packCount: v.packCount,
        capsuleCount: v.capsuleCount,
        netWeightGrams: v.netWeightGrams,
        isDefault: v.isDefault,
        sortOrder: v.sortOrder,
        stockQuantity: v.stockQuantity,
        reservedQuantity: 0,
        lowStockThreshold: 15,
        allowBackorder: false,
        movements: [
          {
            id: `mov-init-${v.sku}`,
            delta: v.stockQuantity,
            reason: 'BATCH_YMM_2611_A4_SEED',
            createdBy: adminUser.email,
            createdAt: new Date(),
          },
        ],
      },
    });
  }

  // Verified Customer Experiences (exact 3 testimonials)
  await prisma.review.deleteMany({ where: { productId: product.id } });
  await prisma.review.createMany({
    data: [
      {
        productId: product.id,
        userId: customerUser.id,
        authorName: 'Rajesh Kulkarni, Pune',
        authorEmail: 'rajesh.kulkarni@example.com',
        rating: 5,
        title: 'Visible reduction in post-dinner heaviness',
        body: 'Completed my 60-day course last week. Post-dinner heaviness has reduced noticeably and I liked that the batch lab report is right on the page.',
        images: [],
        isVerifiedPurchase: true,
        status: ReviewStatus.APPROVED,
        createdAt: new Date('2026-11-20T10:00:00Z'),
      },
      {
        productId: product.id,
        authorName: 'Meera Nair, Kochi',
        authorEmail: 'meera.nair@example.com',
        rating: 5,
        title: 'Very gentle on the stomach',
        body: 'No harsh laxative effect at all. Very gentle on the stomach and easy to take with warm water after meals.',
        images: [],
        isVerifiedPurchase: true,
        status: ReviewStatus.APPROVED,
        createdAt: new Date('2026-11-25T10:00:00Z'),
      },
      {
        productId: product.id,
        authorName: 'Ankit Sharma, Jaipur',
        authorEmail: 'ankit.sharma@example.com',
        rating: 5,
        title: 'Solid packaging and transparent COA',
        body: 'Ordered the 90-day pack for my father after checking the heavy metal test results. Fast COD delivery and solid glass packaging.',
        images: [],
        isVerifiedPurchase: true,
        status: ReviewStatus.APPROVED,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      },
    ],
  });

  // Coupons
  await prisma.coupon.upsert({
    where: { code: 'SANTHARI10' },
    update: {},
    create: {
      code: 'SANTHARI10',
      description: '10% off your Santhari Ayurveda wellness course',
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      minOrderAmount: 500,
      maxDiscountAmount: 300,
      usageLimit: 1000,
      isActive: true,
    },
  });

  await prisma.coupon.upsert({
    where: { code: 'LIVER50' },
    update: {},
    create: {
      code: 'LIVER50',
      description: 'Flat ₹50 off on Yakrit Medh Mukti Tablets',
      discountType: DiscountType.FIXED,
      discountValue: 50,
      minOrderAmount: 550,
      usageLimit: 500,
      isActive: true,
    },
  });

  console.log('Santhari Ayurveda MongoDB Atlas seed completed! Admin:', adminEmail);
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
