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
      codEnabled: false,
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
      codEnabled: false,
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
      'Batch YMM-2611-A4 NABL Lab-Tested • Free Pan-India Shipping • UPI, Cards & NetBanking',
    promoBannerEnabled: true,
    promoBannerTitle: 'NABL Accredited Batch COA',
    promoBannerSubtitle: 'Batch YMM-2611-A4 • Free Pan-India Shipping & UPI Available',
    promoBannerEndsAt: new Date(Date.now() + 1000 * 60 * 60 * 72),
    originEyebrow: 'यकृत् मेध मुक्ति • Classical Ayurvedic Liver & Metabolic Support',
    sanskritWord: 'यकृत् मेध मुक्ति',
    botanicalSubtitle: 'Eureka Analytical Services Pvt. Ltd. • NABL TC-7842 • ISO/IEC 17025',
    storyHeadline: 'Choose Your Yakrit Medh Mukti Course',
    storyHighlight: 'Ayurveda Supports Daily Routine, One Step at a Time',
    storyPillars: [
      {
        title: '10-Day Starter Course',
        subtitle:
          '1 Bottle • 20 Tablets • ₹2,199 (Reference price: ₹2,499) — Designed for adults beginning a structured 10-day herbal wellness routine (2 tablets/day).',
      },
      {
        title: '20-Day Wellness Course',
        subtitle:
          '1 Bottle • 40 Tablets • ₹3,999 (Reference price: ₹4,499) — Two-step daily tablet supply to stay consistent alongside balanced meals and hydration.',
      },
      {
        title: '30-Day Complete Course',
        subtitle:
          '1 Bottle • 60 Tablets • ₹5,499 (Reference price: ₹6,499) — Full 30-day supply at our lowest per-day cost (₹183.30/day) for steady daily routine adherence.',
      },
    ],
    brandStoryEyebrow: 'BATCH METADATA & COA',
    brandStoryTitle: 'Lab-Verified Batch Certificate of Analysis',
    brandStoryBody:
      'Yakrit Medh Mukti is a classical Ayurvedic tablet formulation crafted for adults seeking gentle daily support for digestive comfort, natural metabolic balance, and everyday liver wellness. Prepared with traditional extracts of Kutki, Bhumi Amla, Kalmegh, Haritaki, and Guduchi.',
    sourcingDetails:
      'Batch YMM-2611-A4 was tested at Eureka Analytical Services Pvt. Ltd. (NABL TC-7842, ISO/IEC 17025, 14 Nov 2026) for heavy metals, aflatoxins, and microbial parameters against AYUSH permissible limits.',
    deliveryCommitment: 'Dispatched within 24 hours · GMP Certified Facility',
    panIndiaShipping: 'Free Pan-India Shipping • UPI, Cards & NetBanking',
    intlShipping: 'Tracked international dispatch available at checkout.',
    orderTrackingNote: 'Track live courier dispatch anytime on /track-order.',
    finalCtaEyebrow: 'BATCH YMM-2611-A4 • NABL TESTED',
    finalCtaHeadline: 'Order Yakrit Medh Mukti Tablets',
    finalCtaDescription:
      'Select a 10-, 20-, or 30-day course option backed by batch-level NABL & ISO/IEC 17025 contaminant testing.',
    trustBadges: [
      { label: 'NABL Lab-Tested', detail: 'TC-7842 Accredited' },
      { label: '100% Herbal Actives', detail: 'Kutki, Bhumi Amla & Kalmegh' },
      { label: 'Tested vs. AYUSH Limits', detail: 'Batch YMM-2611-A4 COA' },
      { label: 'UPI & Cards Ready', detail: 'Free Pan-India Shipping' },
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
      amountPerServing: 'As per approved label directions',
      description: 'Traditionally valued in Ayurveda to support hepatic comfort and digestion',
      sortOrder: 0,
    },
    {
      id: 'ing-1',
      name: 'KUTKI',
      botanicalName: 'Picrorhiza kurroa',
      source: '/assets/santhari/image2.jpg',
      partUsed: 'Rhizome',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: 'As per approved label directions',
      description: 'Classical bitter root used to support bile secretion and digestive balance',
      sortOrder: 1,
    },
    {
      id: 'ing-2',
      name: 'BHUMYAMALAKI',
      botanicalName: 'Phyllanthus niruri',
      source: '/assets/santhari/image3.jpg',
      partUsed: 'Whole Plant',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: 'As per approved label directions',
      description: 'Traditional Ayurvedic herb supportive of everyday liver wellness',
      sortOrder: 2,
    },
    {
      id: 'ing-3',
      name: 'HARITAKI',
      botanicalName: 'Terminalia chebula',
      source: '/assets/santhari/image4.jpg',
      partUsed: 'Fruit Pericarp',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: 'As per approved label directions',
      description: 'Supports gentle digestive comfort and daily bowel regularity',
      sortOrder: 3,
    },
    {
      id: 'ing-4',
      name: 'GUDUCHI / GILOY',
      botanicalName: 'Tinospora cordifolia',
      source: '/assets/santhari/image5.jpg',
      partUsed: 'Stem',
      amountPerCapsule: 'Classical Ratio',
      amountPerServing: 'As per approved label directions',
      description: 'Renowned Rasayana botanical supporting general vitality and balance',
      sortOrder: 4,
    },
  ];

  const embeddedBenefits = [
    {
      id: 'ben-0',
      stepNumber: '01',
      sanskritTerm: 'यकृत्',
      title: 'Supports Everyday Liver Wellness',
      description:
        'Bhumi Amla and Kutki are traditionally included in classical formulations to support natural liver vitality as part of a balanced routine.',
      supportingLabel: '/assets/santhari/benefit_liver_detox.jpg',
      focalX: 0.5,
      focalY: 0.4,
      sortOrder: 0,
    },
    {
      id: 'ben-1',
      stepNumber: '02',
      sanskritTerm: 'मेध',
      title: 'Supports Healthy Lipid & Digestive Balance',
      description:
        'Traditionally used for Medh and Agni balance, helping you feel lighter after meals alongside nutritious home-cooked food.',
      supportingLabel: '/assets/santhari/benefit_fat_metabolism.jpg',
      focalX: 0.5,
      focalY: 0.4,
      sortOrder: 1,
    },
    {
      id: 'ben-2',
      stepNumber: '03',
      sanskritTerm: 'अग्नि',
      title: 'Promotes Digestive Comfort',
      description:
        'Kalmegh and Haritaki support gentle digestive ease and everyday comfort without relying on harsh synthetic laxatives.',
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
    headline: 'Consistent Daily Wellness Routine',
    highlightText: 'Best Paired With Home-Style Meals',
    dailyDosage: 'As Directed — 1 tablet twice daily (2 tablets/day) or as advised by physician',
    recommendedTime: 'After Main Meals — 15–20 minutes post breakfast & dinner',
    waterInstruction: '250 ml Lukewarm Water — Supports comfortable daily intake',
    steps: [
      {
        step: 'Consistent Daily Routine',
        detail:
          'Intended for adults seeking a steady herbal supplement routine alongside balanced nutrition and an active lifestyle.',
      },
      {
        step: 'Best Paired With Home-Style Meals',
        detail:
          'Pairing your 10-, 20-, or 30-day supply with light, home-cooked meals, hydration, and regular walking supports overall digestive ease.',
      },
    ],
    purityPills: [
      'NABL Lab-Tested',
      '100% Herbal Actives',
      'Tested vs. AYUSH Limits',
      'UPI & Cards Ready',
      'GMP Certified Facility',
    ],
    closingQuote: 'Free Pan-India Shipping • UPI, Cards & NetBanking Accepted',
  };

  const embeddedSafety = {
    suitabilityTitle: 'Safety & Usage Advisory',
    suitabilityScenarios: [
      {
        title: 'Adult Wellness Support',
        description:
          'Formulated for adults (18+) looking to complement their everyday dietary and lifestyle routine.',
      },
      {
        title: 'Label & Medical Consistency',
        description:
          'Use strictly as directed on the bottle label. Individual experiences vary with diet and lifestyle.',
      },
    ],
    considerations: [
      'Confirm bottle count, tablet count, and serving size against your product label prior to use.',
      'Not intended to diagnose, treat, cure, or prevent any disease.',
    ],
    warnings:
      'Intended for adults 18+ only. An Ayurvedic proprietary formulation, not intended to diagnose, treat, cure, or prevent any disease.',
    contraindications:
      'If you are pregnant, nursing, have an existing medical condition, or take prescription medication for liver, thyroid, or blood sugar, consult a qualified physician before use.',
    disclaimer:
      'Intended for adults 18+ only. An Ayurvedic proprietary formulation, not intended to diagnose, treat, cure, or prevent any disease. Lab testing covers the stated batch contaminant & microbial parameters only. Consult your physician before use if pregnant, nursing, or on medication.',
  };

  const embeddedFaqs = [
    {
      id: 'faq-0',
      category: 'Formulation',
      question: 'What botanical ingredients are in Yakrit Medh Mukti Tablets?',
      answer:
        'Yakrit Medh Mukti combines traditional Ayurvedic extracts of Kutki, Bhumi Amla, Kalmegh, Haritaki, and Guduchi crafted for daily digestive and liver wellness support.',
      sortOrder: 0,
      isPublished: true,
    },
    {
      id: 'faq-1',
      category: 'Course Duration',
      question: 'What is the difference between the 10-Day, 20-Day, and 30-Day courses?',
      answer:
        'Each course offers a distinct supply duration with clear bottle and tablet counts: 10-Day Starter (1 Bottle · 20 Tablets · ₹2,199), 20-Day Wellness (1 Bottle · 40 Tablets · ₹3,999), and 30-Day Complete (1 Bottle · 60 Tablets · ₹5,499).',
      sortOrder: 1,
      isPublished: true,
    },
    {
      id: 'faq-2',
      category: 'Safety & Testing',
      question: 'What does the NABL batch report for Batch YMM-2611-A4 cover?',
      answer:
        'Eureka Analytical Services Pvt. Ltd. (NABL TC-7842 / ISO/IEC 17025, dated 14 Nov 2026) tested Batch YMM-2611-A4 against AYUSH permissible limits for heavy metals (Pb, As, Hg, Cd), aflatoxins, and microbial parameters. It reflects purity testing for that batch sample rather than clinical efficacy claims.',
      sortOrder: 2,
      isPublished: true,
    },
  ];

  const product = await prisma.product.upsert({
    where: { slug: 'yakrit-medh-mukti-tablets' },
    update: {
      name: 'Yakrit Medh Mukti Tablets',
      subtitle: 'यकृत् मेध मुक्ति • Classical Ayurvedic Liver & Metabolic Care',
      description:
        'Classical Ayurvedic botanical formulation crafted to support everyday digestive comfort and general liver wellness—independently batch-tested at an NABL-accredited laboratory for heavy metals, mycotoxins, and microbial parameters.',
      price: 5499.0,
      compareAtPrice: 6499.0,
      sku: 'SA-YMM-30',
      status: ProductStatus.ACTIVE,
      seoTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
      metaDescription:
        'Yakrit Medh Mukti Tablets by Santhari Ayurveda. Choose 10-, 20-, or 30-day courses with batch-tested NABL COA, free Pan-India shipping & online UPI/Cards.',
      ogImageUrl: '/assets/santhari/oooo.png',
      categoryName: 'Liver & Metabolic Care',
      categorySlug: 'liver-metabolic-care',
      highlights: [
        'NABL Lab-Tested Batch',
        '100% Herbal Actives',
        'Tested vs. AYUSH Limits',
        'UPI & Cards Ready',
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
      subtitle: 'यकृत् मेध मुक्ति • Classical Ayurvedic Liver & Metabolic Care',
      description:
        'Classical Ayurvedic botanical formulation crafted to support everyday digestive comfort and general liver wellness—independently batch-tested at an NABL-accredited laboratory for heavy metals, mycotoxins, and microbial parameters.',
      highlights: [
        'NABL Lab-Tested Batch',
        '100% Herbal Actives',
        'Tested vs. AYUSH Limits',
        'UPI & Cards Ready',
      ],
      price: 5499.0,
      compareAtPrice: 6499.0,
      currency: 'INR',
      sku: 'SA-YMM-30',
      status: ProductStatus.ACTIVE,
      seoTitle: 'Yakrit Medh Mukti Tablets — Santhari Ayurveda',
      metaDescription:
        'Yakrit Medh Mukti Tablets by Santhari Ayurveda. Choose 10-, 20-, or 30-day courses with batch-tested NABL COA, free Pan-India shipping & online UPI/Cards.',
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

  // Deactivate legacy 60/90-day course SKUs so old orders stay intact while storefront renders 10/20/30-day packs only
  await prisma.productVariant.updateMany({
    where: {
      productId: product.id,
      sku: { in: ['SA-YMM-60', 'SA-YMM-90'] },
    },
    data: { isActive: false, isDefault: false },
  });

  // 3 Exact 10 / 20 / 30-Day Course Variants
  const courseVariants = [
    {
      sku: 'SA-YMM-10',
      title: '10-Day Starter Course',
      subtitle: '1 Bottle • 20 Tablets (20/bottle) • 10-day supply • ₹219.90 / day',
      badgeText: null,
      price: 2199.0,
      compareAtPrice: 2499.0,
      packCount: 1,
      capsuleCount: 20,
      netWeightGrams: 15,
      isDefault: false,
      sortOrder: 0,
      stockQuantity: 1500,
    },
    {
      sku: 'SA-YMM-20',
      title: '20-Day Wellness Course',
      subtitle: '1 Bottle • 40 Tablets (40/bottle) • 20-day supply • Save ₹500 (₹199.95/day)',
      badgeText: 'Save ₹500',
      price: 3999.0,
      compareAtPrice: 4499.0,
      packCount: 1,
      capsuleCount: 40,
      netWeightGrams: 30,
      isDefault: false,
      sortOrder: 1,
      stockQuantity: 1800,
    },
    {
      sku: 'SA-YMM-30',
      title: '30-Day Complete Course',
      subtitle: '1 Bottle • 60 Tablets (60/bottle) • 30-day supply • Save ₹1,000 (₹183.30/day)',
      badgeText: 'Complete Course',
      price: 5499.0,
      compareAtPrice: 6499.0,
      packCount: 1,
      capsuleCount: 60,
      netWeightGrams: 45,
      isDefault: true,
      sortOrder: 2,
      stockQuantity: 2400,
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

  // Clear illustrative demo reviews so only genuine moderated customer reviews appear
  await prisma.review.deleteMany({ where: { productId: product.id } });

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

  // Default Delhi Warehouse & Shipping Settings inside AdminSettings (MongoDB 0-extra-collection architecture)
  const existingSettings = await prisma.adminSettings.findUnique({ where: { id: 'default' } });
  const envPickupLoc = (process.env.DELHIVERY_PICKUP_LOCATION || '').trim();
  const warehouseCode = envPickupLoc || 'DELHI_MAIN_WAREHOUSE';
  const defaultWarehouseId = existingSettings?.warehouses?.[0]?.id || 'wh-delhi-main';

  const needsSeedShipping =
    !existingSettings?.shippingSettings ||
    !existingSettings?.warehouses ||
    existingSettings.warehouses.length === 0;

  if (needsSeedShipping) {
    await prisma.adminSettings.update({
      where: { id: 'default' },
      data: {
        warehouses: existingSettings?.warehouses?.length
          ? existingSettings.warehouses
          : [
              {
                id: defaultWarehouseId,
                displayName: 'Delhi Main Warehouse',
                warehouseCode,
                registeredName: envPickupLoc || null,
                address:
                  'Kh. No. 522-523, Subhash Mohalla, B-14/44/1, Ground Floor, Subhash Vihar, Gali Number 20, New Delhi',
                landmark: 'Eshak Tea Stall',
                city: 'Delhi',
                state: 'Delhi',
                pincode: '110053',
                country: 'India',
                countryCode: 'IN',
                timezone: 'Asia/Kolkata',
                contactName: process.env.DELHIVERY_PICKUP_CONTACT_NAME || null,
                contactPhone: process.env.DELHIVERY_PICKUP_PHONE || null,
                contactEmail: process.env.DELHIVERY_PICKUP_EMAIL || null,
                returnAddress:
                  'Kh. No. 522-523, Subhash Mohalla, B-14/44/1, Ground Floor, Subhash Vihar, Gali Number 20, New Delhi',
                returnCity: 'Delhi',
                returnState: 'Delhi',
                returnPincode: '110053',
                returnCountry: 'India',
                returnPhone: process.env.DELHIVERY_PICKUP_PHONE || null,
                isDefaultPickup: true,
                isDefaultReturn: true,
                isActive: true,
                isVerifiedWithProvider: false,
                verificationNote:
                  'Pending exact registered warehouse verification & contact info confirmation in Delhivery One.',
              },
            ],
        pickupRequests: existingSettings?.pickupRequests || [],
        shippingSettings: {
          set: existingSettings?.shippingSettings || {
            delhiveryEnabled: true,
            manualBookingEnabled: true,
            autoBookingEnabled: true,
            bulkBookingEnabled: true,
            requirePaymentVerified: true,
            requirePackingCompleted: true,
            autoPickupEnabled: true,
            trackingSyncEnabled: true,
            trackingSyncIntervalMins: 15,
            customerNotifications: true,
            ndrManagementEnabled: true,
            reversePickupEnabled: true,
            returnQcEnabled: true,
            returnWindowDays: 7,
            exchangeAllowed: true,
            refundPolicyNote:
              'Prepaid refunds follow verified return receipt and quality check or pre-dispatch cancellation verification.',
            defaultShippingMode: 'SURFACE',
            volumetricDivisor: 5000,
            defaultPackageWeightGrams: 250,
            defaultLengthCm: 12,
            defaultWidthCm: 8,
            defaultHeightCm: 8,
            flatShippingFee: 0,
            freeShippingThreshold: 0,
            weightBasedRatePer500g: 0,
            defaultPickupWarehouseId: defaultWarehouseId,
            defaultReturnWarehouseId: defaultWarehouseId,
            updatedFromAdmin: false,
          },
        },
      },
    });
  }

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
