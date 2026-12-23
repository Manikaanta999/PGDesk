import type { LanguageCode } from '../lib/i18n';

export type HomeRole = 'OWNER' | 'STUDENT';

export interface HomePageCopy {
  roleSwitch: {
    ariaLabel: string;
    owner: string;
    student: string;
  };
  searchKicker: string;
  hero: {
    owner: {
      headline: string;
      altHeadlineOption: string;
      subline: string;
      primaryCta: string;
      secondaryCta: string;
      voiceBtnPlay: string;
      voiceBtnStop: string;
      sampleBadge: string;
      sampleTitle: string;
      sampleSub: string;
      filledSuffix: string;
      filterAll: string;
      filterVacant: string;
      filterNotice: string;
      replayFill: string;
    };
    student: {
      headline: string;
      subline: string;
      primaryCta: string;
      secondaryCta: string;
      searchPlaceholder: string;
      searchBtn: string;
      sampleBadge: string;
      rentDueLabel: string;
      rentDueMeta: string;
      payProofBtn: string;
      receiptsLabel: string;
      menuLabel: string;
      repairLabel: string;
    };
  };
  promises: {
    eyebrow: string;
    title: string;
    beforeAfterLabel: string;
    beforeTitle: string;
    afterTitle: string;
    ownerCards: Array<{
      title: string;
      line: string;
      imgSrc: string;
      imgAlt: string;
    }>;
    studentCards: Array<{
      title: string;
      line: string;
      imgSrc: string;
      imgAlt: string;
    }>;
  };
  goodDay: {
    ownerEyebrow: string;
    ownerTitle: string;
    ownerCounterPrefix: string;
    ownerCounterSuffix: string;
    ownerPaidTick: string;
    ownerWhatsappBubble: string;
    studentEyebrow: string;
    studentTitle: string;
    studentPaidText: string;
    studentMenuTitle: string;
    studentMenuText: string;
    videoBadge: string;
    videoTitle: string;
    videoSub: string;
    videoBtn: string;
  };
  twoPhones: {
    eyebrow: string;
    title: string;
    subtitle: string;
    ownerPhoneLabel: string;
    ownerItems: Array<{ title: string; detail: string; status: string }>;
    studentPhoneLabel: string;
    studentItems: Array<{ title: string; detail: string; status: string }>;
    tapHint: string;
  };
  priceTrust: {
    ownerPlanBadge: string;
    ownerPriceHeadline: string;
    ownerPriceSub: string;
    ownerPoints: string[];
    calculatorLink: string;
    studentFreeTitle: string;
    studentFreeBody: string;
    studentOpenBtn: string;
    studentFindBtn: string;
    trustTitle: string;
    trustSub: string;
    privacyPill: string;
    whatsappLinkLabel: string;
  };
  faq: {
    title: string;
    moreLink: string;
    items: Array<{ q: string; a: string }>;
  };
  toolsRow: {
    title: string;
    allLink: string;
    items: Array<{ title: string; desc: string; to: string }>;
  };
  mobileBar: {
    whatsapp: string;
    callOrDemo: string;
  };
}

export const LANDING_HOME_COPY: Record<LanguageCode, HomePageCopy> = {
  en: {
    roleSwitch: {
      ariaLabel: 'Choose your view',
      owner: 'I run a hostel',
      student: "I'm a student or parent",
    },
    searchKicker: 'Hostel & PG Management Software',
    hero: {
      owner: {
        headline: 'Run your hostel from your phone.',
        altHeadlineOption: 'Rent collected. Beds full. No register.',
        subline: 'See empty beds, know who paid, send reminders. All on WhatsApp.',
        primaryCta: 'Request Account / List Hostel',
        secondaryCta: 'Watch 30-second demo',
        voiceBtnPlay: 'Telugu voice',
        voiceBtnStop: 'Stop voice',
        sampleBadge: 'Sample hostel',
        sampleTitle: 'Bed Map',
        sampleSub: 'Beds turn green as residents check in',
        filledSuffix: 'of 8 filled',
        filterAll: 'All',
        filterVacant: 'Vacant',
        filterNotice: 'Notice',
        replayFill: 'Replay',
      },
      student: {
        headline: 'Your hostel, in your pocket.',
        subline: "Pay rent, get receipts, see today's menu.",
        primaryCta: 'Open my hostel',
        secondaryCta: 'Find a hostel',
        searchPlaceholder: 'City or college name...',
        searchBtn: 'Search',
        sampleBadge: 'Sample resident view',
        rentDueLabel: 'Rent due: ₹6,500 in 5 days',
        rentDueMeta: 'Room 204',
        payProofBtn: 'Pay and upload proof',
        receiptsLabel: 'Receipts',
        menuLabel: "Today's menu",
        repairLabel: 'Report problem',
      },
    },
    promises: {
      eyebrow: 'How it helps',
      title: 'Three things working together',
      beforeAfterLabel: 'Paper register vs PGMantra screen',
      beforeTitle: 'Paper register',
      afterTitle: 'PGMantra app',
      ownerCards: [
        {
          title: 'See empty beds',
          line: 'Check room and bed vacancy fast.',
          imgSrc: '/images/showcase/bed-map.webp',
          imgAlt: 'PGMantra room and bed map showing vacant and occupied beds',
        },
        {
          title: 'Know who paid',
          line: 'Paid, Pending & Partial rent clear.',
          imgSrc: '/images/showcase/rent-status.webp',
          imgAlt: 'PGMantra rent overview showing paid, partial, and pending rows',
        },
        {
          title: 'Reminders go out',
          line: '150 free monthly WhatsApp alerts.',
          imgSrc: '/images/showcase/whatsapp-alerts.webp',
          imgAlt: 'PGMantra WhatsApp rent reminder screen',
        },
      ],
      studentCards: [
        {
          title: 'Pay with proof',
          line: 'Upload any PhonePe or GPay screenshot.',
          imgSrc: '/images/showcase/rent-status.webp',
          imgAlt: 'PGMantra clear rent payment status view',
        },
        {
          title: 'Get receipts',
          line: 'Download your paid rent receipt anytime.',
          imgSrc: '/images/showcase/payment-receipt.webp',
          imgAlt: 'PGMantra payment transaction receipt preview',
        },
        {
          title: "See today's menu",
          line: 'Check meals, notices & repair status.',
          imgSrc: '/images/showcase/student-portal.webp',
          imgAlt: 'PGMantra student portal mobile screen',
        },
      ],
    },
    goodDay: {
      ownerEyebrow: 'A good day',
      ownerTitle: '1st of the month, 9 AM',
      ownerCounterPrefix: 'Paid today:',
      ownerCounterSuffix: 'of 50',
      ownerPaidTick: 'Paid tick & receipt sent',
      ownerWhatsappBubble:
        'Sample: ₹6,500 paid by Kiran (Room 204). Receipt #1042 ready.',
      studentEyebrow: 'A good day',
      studentTitle: 'Rent paid & menu checked',
      studentPaidText: 'Rent Paid ₹6,500 · Receipt in phone',
      studentMenuTitle: "Today's Mess Menu",
      studentMenuText: 'Idli · Sambar Rice · Chapati',
      videoBadge: 'Telugu Demo',
      videoTitle: 'Watch how a hostel works',
      videoSub: 'Friendly Telugu walkthrough with real screens.',
      videoBtn: 'Play Video',
    },
    twoPhones: {
      eyebrow: 'Two phones',
      title: 'Owner & student screens',
      subtitle: 'Tap a phone to inspect daily actions.',
      ownerPhoneLabel: 'Owner phone',
      ownerItems: [
        { title: 'Rooms', detail: '38/42 beds filled · 4 vacant', status: 'Ready' },
        { title: 'Rent due', detail: 'Check payment screenshots fast', status: 'Pending' },
        { title: 'Staff', detail: 'Separate warden login', status: 'Private' },
      ],
      studentPhoneLabel: 'Student phone',
      studentItems: [
        { title: 'Pay rent', detail: 'Upload UPI proof in seconds', status: 'Paid' },
        { title: "Today's menu", detail: 'Meals & hostel timings', status: 'Today' },
        { title: 'Complaint', detail: 'Wi-Fi or water repair photo', status: 'Updated' },
      ],
      tapHint: 'Tap',
    },
    priceTrust: {
      ownerPlanBadge: '30-Day Trial · First 100 Hostels',
      ownerPriceHeadline: '₹50/hostel + ₹1/filled bed',
      ownerPriceSub: 'Min ₹99/mo after trial. Empty beds are free.',
      ownerPoints: [
        '150 free monthly WhatsApp alerts included',
        'Separate warden login & private tenant IDs',
        'Rent receipts (GST if registered)',
      ],
      calculatorLink: 'Full pricing calculator →',
      studentFreeTitle: 'Free for students & parents',
      studentFreeBody:
        'Ask your hostel to join PGMantra for instant receipts and menu updates.',
      studentOpenBtn: 'Open my hostel',
      studentFindBtn: 'Find a hostel',
      trustTitle: 'Built in Vijayawada · WhatsApp Support',
      trustSub: 'Made for boys & girls hostels across India.',
      privacyPill: 'Your data is private',
      whatsappLinkLabel: 'WhatsApp alert rules →',
    },
    faq: {
      title: 'Common Questions',
      moreLink: 'All questions →',
      items: [
        {
          q: 'How much does PGMantra cost after the 30-day free trial?',
          a: 'Launch pricing for the first 100 eligible hostels is ₹50 per hostel plus ₹1 per filled bed per month (minimum ₹99/month), including 150 free monthly WhatsApp reminders.',
        },
        {
          q: 'Can my warden use this without computer training?',
          a: 'Yes. Every screen uses plain labels in both English and Telugu.',
        },
        {
          q: 'How do students pay rent and get receipts?',
          a: 'Students open their hostel login, upload their UPI screenshot, and download rent receipts anytime.',
        },
        {
          q: 'Is my hostel and student data private?',
          a: 'Yes. Student ID details and payment screenshots are encrypted and visible only to your authorised hostel team.',
        },
      ],
    },
    toolsRow: {
      title: 'Free Tools',
      allLink: 'All tools →',
      items: [
        {
          title: 'Electricity Splitter',
          desc: 'Split sub-meter & AC bills.',
          to: '/tools/electricity-bill-splitter',
        },
        {
          title: 'WhatsApp Reminder Tool',
          desc: 'English, Telugu & Tenglish alerts.',
          to: '/tools/whatsapp-rent-reminder-generator',
        },
        {
          title: 'Roommate Splitter',
          desc: 'Split shared mess & Wi-Fi bills.',
          to: '/tools/roommate-expense-splitter',
        },
      ],
    },
    mobileBar: {
      whatsapp: 'WhatsApp',
      callOrDemo: 'List Your Hostel',
    },
  },
  // All Telugu homepage translations below require native review (NEEDS-REVIEW)
  te: {
    roleSwitch: {
      ariaLabel: 'మీ పాత్రను ఎంచుకోండి', // NEEDS-REVIEW
      owner: 'నేను హాస్టల్ నడుపుతున్నాను', // NEEDS-REVIEW
      student: 'నేను విద్యార్థి లేదా తల్లిదండ్రిని', // NEEDS-REVIEW
    },
    searchKicker: 'Hostel & PG Management Software — తెలుగులో నిర్వహించండి', // NEEDS-REVIEW
    hero: {
      owner: {
        headline: 'మీ హాస్టల్‌ను మీ ఫోన్ నుండే నడపండి.', // NEEDS-REVIEW
        altHeadlineOption: 'అద్దె వచ్చింది. బెడ్లు నిండాయి. రిజిస్టర్ అవసరం లేదు.', // NEEDS-REVIEW
        subline: 'ఖాళీ బెడ్లు చూడండి, ఎవరు కట్టారో తెలుసుకోండి, WhatsApp లో రిమైండర్లు పంపండి.', // NEEDS-REVIEW
        primaryCta: '30 రోజులు ఉచితంగా ప్రారంభించండి', // NEEDS-REVIEW
        secondaryCta: 'డెమో వీడియో చూడండి', // NEEDS-REVIEW
        voiceBtnPlay: 'తెలుగులో వినండి (12 సె)', // NEEDS-REVIEW
        voiceBtnStop: 'వాయిస్ ఆపండి', // NEEDS-REVIEW
        sampleBadge: 'నమూనా హాస్టల్', // NEEDS-REVIEW
        sampleTitle: 'బెడ్ మ్యాప్ · ఫ్లోర్ 1 & 2', // NEEDS-REVIEW
        sampleSub: 'విద్యార్థులు చేరగానే బెడ్లు గ్రీన్‌గా మారతాయి', // NEEDS-REVIEW
        filledSuffix: 'బెడ్లు నిండాయి (మొత్తం 8)', // NEEDS-REVIEW
        filterAll: 'అన్నీ', // NEEDS-REVIEW
        filterVacant: 'ఖాళీవి', // NEEDS-REVIEW
        filterNotice: 'నోటీసు', // NEEDS-REVIEW
        replayFill: 'మళ్లీ చూడండి', // NEEDS-REVIEW
      },
      student: {
        headline: 'మీ హాస్టల్ వివరాలు మీ ఫోన్‌లోనే.', // NEEDS-REVIEW
        subline: 'అద్దె కట్టండి, రశీదు పొందండి, ఈరోజు మెనూ చూడండి.', // NEEDS-REVIEW
        primaryCta: 'నా హాస్టల్ తెరవండి', // NEEDS-REVIEW
        secondaryCta: 'హాస్టల్ వెతకండి', // NEEDS-REVIEW
        searchPlaceholder: 'నగరం లేదా కాలేజీ పేరుతో వెతకండి...', // NEEDS-REVIEW
        searchBtn: 'హాస్టల్ వెతకండి', // NEEDS-REVIEW
        sampleBadge: 'నమూనా విద్యార్థి వ్యూ', // NEEDS-REVIEW
        rentDueLabel: 'బాకీ అద్దె: 5 రోజుల్లో ₹6,500', // NEEDS-REVIEW
        rentDueMeta: 'రూమ్ 204 · డిసెంబర్ అద్దె', // NEEDS-REVIEW
        payProofBtn: 'చెల్లించి స్క్రీన్‌షాట్ పెట్టండి', // NEEDS-REVIEW
        receiptsLabel: 'రశీదులు', // NEEDS-REVIEW
        menuLabel: 'ఈరోజు మెనూ', // NEEDS-REVIEW
        repairLabel: 'సమస్య తెలపండి', // NEEDS-REVIEW
      },
    },
    promises: {
      eyebrow: 'సులభమైన స్క్రీన్', // NEEDS-REVIEW
      title: 'మీ హాస్టల్ కోసం మూడు ప్రధాన సౌకర్యాలు', // NEEDS-REVIEW
      beforeAfterLabel: 'జరపండి: పేపర్ రిజిస్టర్ vs PGMantra స్క్రీన్', // NEEDS-REVIEW
      beforeTitle: 'పాత నోట్‌బుక్ లెక్కలు', // NEEDS-REVIEW
      afterTitle: 'సరళమైన ఫోన్ స్క్రీన్', // NEEDS-REVIEW
      ownerCards: [
        {
          title: 'ఖాళీ బెడ్లు చూడండి', // NEEDS-REVIEW
          line: 'ఏ రూమ్‌లో ఎన్ని బెడ్లు ఖాళీగా ఉన్నాయో వెంటనే తెలుసుకోండి.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/bed-map.webp',
          imgAlt: 'PGMantra ఖాళీ మరియు నిండిన బెడ్ల మ్యాప్', // NEEDS-REVIEW
        },
        {
          title: 'ఎవరు కట్టారో తెలుసుకోండి', // NEEDS-REVIEW
          line: 'కట్టినవి, బాకీ ఉన్నవి, సగం కట్టినవి స్పష్టంగా కనిపిస్తాయి.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/rent-status.webp',
          imgAlt: 'PGMantra అద్దె స్థితి జాబితా', // NEEDS-REVIEW
        },
        {
          title: 'రిమైండర్లు ఆటోమేటిక్‌గా వెళ్తాయి', // NEEDS-REVIEW
          line: 'నెలకు 150 ఉచిత WhatsApp అలర్ట్లు మరియు రశీదులు.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/whatsapp-alerts.webp',
          imgAlt: 'PGMantra WhatsApp అద్దె రిమైండర్ స్క్రీన్', // NEEDS-REVIEW
        },
      ],
      studentCards: [
        {
          title: 'ప్రూఫ్‌తో అద్దె కట్టండి', // NEEDS-REVIEW
          line: 'PhonePe లేదా GPay స్క్రీన్‌షాట్ 10 సెకన్లలో అప్‌లోడ్ చేయండి.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/rent-status.webp',
          imgAlt: 'PGMantra అద్దె చెల్లింపు స్థితి', // NEEDS-REVIEW
        },
        {
          title: 'రశీదులు పొందండి', // NEEDS-REVIEW
          line: 'ఎప్పుడైనా PDF రశీదు ఫోన్‌లో డౌన్‌లోడ్ చేసుకోండి.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/payment-receipt.webp',
          imgAlt: 'PGMantra చెల్లింపు రశీదు', // NEEDS-REVIEW
        },
        {
          title: 'ఈరోజు మెనూ చూడండి', // NEEDS-REVIEW
          line: 'భోజన సమయాలు, నోటీసులు మరియు రిపేర్ అప్‌డేట్లు చూడండి.', // NEEDS-REVIEW
          imgSrc: '/images/showcase/student-portal.webp',
          imgAlt: 'PGMantra విద్యార్థి పోర్టల్', // NEEDS-REVIEW
        },
      ],
    },
    goodDay: {
      ownerEyebrow: 'హాయిగా ఉండే రోజు', // NEEDS-REVIEW
      ownerTitle: 'నెల 1వ తేదీ, ఉదయం 9 గంటలకు', // NEEDS-REVIEW
      ownerCounterPrefix: 'ఈరోజు అందిన అద్దెలు:', // NEEDS-REVIEW
      ownerCounterSuffix: '/ 50',
      ownerPaidTick: 'అద్దె నిర్ధారించబడింది & రశీదు పంపబడింది', // NEEDS-REVIEW
      ownerWhatsappBubble:
        'నమూనా హాస్టల్: కిరణ్ (రూమ్ 204) నుండి ₹6,500 అందింది. రశీదు #1042 సిద్ధం.', // NEEDS-REVIEW
      studentEyebrow: 'హాయిగా ఉండే రోజు', // NEEDS-REVIEW
      studentTitle: 'అద్దె కట్టడం, రశీదు పొందడం చాలా సులభం', // NEEDS-REVIEW
      studentPaidText: 'అద్దె చెల్లింపు ₹6,500 పూర్తయింది · రశీదు ఫోన్‌లో ఉంది', // NEEDS-REVIEW
      studentMenuTitle: 'ఈరోజు మెస్ మెనూ', // NEEDS-REVIEW
      studentMenuText: 'అల్పాహారం: ఇడ్లీ · మధ్యాహ్నం: అన్నం, సాంబారు · రాత్రి: చపాతీ', // NEEDS-REVIEW
      videoBadge: 'తెలుగు డెమో వీడియో (1:51)', // NEEDS-REVIEW
      videoTitle: 'నోట్‌బుక్ లేకుండా హాస్టల్ ఎలా నడపవచ్చో చూడండి', // NEEDS-REVIEW
      videoSub: 'సులభమైన తెలుగు మాటల్లో & రియల్ యాప్ స్క్రీన్లతో.', // NEEDS-REVIEW
      videoBtn: 'తెలుగు డెమో వీడియో చూడండి', // NEEDS-REVIEW
    },
    twoPhones: {
      eyebrow: 'రెండు ఫోన్లు ఎప్పుడూ ఒకే చోట', // NEEDS-REVIEW
      title: 'ఓనర్ స్క్రీన్ & విద్యార్థి ఫోన్', // NEEDS-REVIEW
      subtitle: 'రెండింటిలో ఏ ఫోన్‌నైనా నొక్కి వివరాలు చూడండి.', // NEEDS-REVIEW
      ownerPhoneLabel: 'ఓనర్ ఫోన్', // NEEDS-REVIEW
      ownerItems: [
        { title: 'గదులు & బెడ్లు', detail: '38/42 బెడ్లు నిండాయి · 4 ఖాళీ', status: 'సిద్ధం' }, // NEEDS-REVIEW
        { title: 'అద్దె బాకీలు', detail: 'UPI స్క్రీన్‌షాట్లను ఒకే క్లిక్‌లో చెక్ చేయండి', status: 'పెండింగ్' }, // NEEDS-REVIEW
        { title: 'సిబ్బంది & ఖర్చులు', detail: 'వార్డెన్ కోసం ప్రత్యేక లాగిన్', status: 'సురక్షితం' }, // NEEDS-REVIEW
      ],
      studentPhoneLabel: 'విద్యార్థి ఫోన్', // NEEDS-REVIEW
      studentItems: [
        { title: 'అద్దె చెల్లించండి', detail: '10 సెకన్లలో UPI ప్రూఫ్ పెట్టండి', status: 'చెల్లించారు' }, // NEEDS-REVIEW
        { title: 'ఈరోజు మెనూ', detail: 'రోజువారీ భోజన వివరాలు', status: 'ఈరోజు' }, // NEEDS-REVIEW
        { title: 'సమస్య తెలపండి', detail: 'ఫోటోతో Wi-Fi లేదా నీటి సమస్య పెట్టండి', status: 'అప్‌డేట్' }, // NEEDS-REVIEW
      ],
      tapHint: 'నొక్కి చూడండి', // NEEDS-REVIEW
    },
    priceTrust: {
      ownerPlanBadge: '30 రోజుల ఉచిత ట్రయల్ · మొదటి 100 హాస్టళ్లకు లాంచ్ ప్లాన్', // NEEDS-REVIEW
      ownerPriceHeadline: 'నెలకు ₹50/హాస్టల్ + నిండిన బెడ్‌కు ₹1 మాత్రమే', // NEEDS-REVIEW
      ownerPriceSub: 'ట్రయల్ తర్వాత కనీస ధర ₹99/నెల. ఖాళీ బెడ్లకు డబ్బులు చెల్లించాల్సిన అవసరం లేదు.', // NEEDS-REVIEW
      ownerPoints: [
        'నెలకు 150 ఉచిత WhatsApp అద్దె రిమైండర్లు ప్రతి హాస్టల్‌కు', // NEEDS-REVIEW
        'వార్డెన్ కోసం ప్రత్యేక లాగిన్ & సురక్షితమైన విద్యార్థి ID వివరాల సేకరణ', // NEEDS-REVIEW
        'నెలవారీ రశీదులు (మీరు GST రిజిస్టర్ అయితే GST వివరాలతో)', // NEEDS-REVIEW
      ],
      calculatorLink: 'పూర్తి ధర & బెడ్ కాలిక్యులేటర్ చూడండి →', // NEEDS-REVIEW
      studentFreeTitle: 'విద్యార్థులకు & తల్లిదండ్రులకు పూర్తిగా ఉచితం', // NEEDS-REVIEW
      studentFreeBody:
        'విద్యార్థులు ఎటువంటి ఫీజు చెల్లించాల్సిన అవసరం లేదు. ఫోన్‌లోనే రశీదులు పొందడానికి మీ హాస్టల్ ఓనర్‌ను PGMantra లో చేరమని చెప్పండి.', // NEEDS-REVIEW
      studentOpenBtn: 'నా హాస్టల్ తెరవండి', // NEEDS-REVIEW
      studentFindBtn: 'హాస్టల్ వెతకండి', // NEEDS-REVIEW
      trustTitle: 'విజయవాడలో రూపొందించబడింది · WhatsApp ద్వారా సపోర్ట్', // NEEDS-REVIEW
      trustSub: 'ఆంధ్రప్రదేశ్, తెలంగాణ మరియు భారతదేశంలోని బాయ్స్, గర్ల్స్ హాస్టళ్ల కోసం.', // NEEDS-REVIEW
      privacyPill: 'మీ డేటా పూర్తిగా ప్రైవేట్', // NEEDS-REVIEW
      whatsappLinkLabel: 'WhatsApp అలర్ట్లు & 150 ఉచిత మెసేజ్‌ల వివరాలు →', // NEEDS-REVIEW
    },
    faq: {
      title: 'సాధారణ ప్రశ్నలు', // NEEDS-REVIEW
      moreLink: 'అన్ని ప్రశ్నలు & సహాయం చూడండి →', // NEEDS-REVIEW
      items: [
        {
          q: '30 రోజుల ట్రయల్ తర్వాత PGMantra ధర ఎంత?', // NEEDS-REVIEW
          a: 'మొదటి 100 అర్హత గల హాస్టళ్లకు నెలకు ₹50/హాస్టల్ + నిండిన బెడ్‌కు ₹1 (కనీసం ₹99/నెల). నెలకు 150 ఉచిత WhatsApp మెసేజ్‌లు ఉంటాయి.', // NEEDS-REVIEW
        },
        {
          q: 'వార్డెన్లు కంప్యూటర్ శిక్షణ లేకుండానే దీనిని వాడవచ్చా?', // NEEDS-REVIEW
          a: 'అవును. WhatsApp వాడగలిగే ఎవరైనా తెలుగు లేదా ఇంగ్లీష్‌లో సులభంగా ఉపయోగించవచ్చు.', // NEEDS-REVIEW
        },
        {
          q: 'విద్యార్థులు అద్దె ఎలా కట్టి రశీదు పొందవచ్చు?', // NEEDS-REVIEW
          a: 'విద్యార్థి పోర్టల్‌లో లాగిన్ అయి UPI స్క్రీన్‌షాట్ అప్‌లోడ్ చేస్తే రశీదు ఫోన్‌లోనే అందుతుంది.', // NEEDS-REVIEW
        },
        {
          q: 'మా హాస్టల్ మరియు విద్యార్థుల వివరాలు సురక్షితంగా ఉంటాయా?', // NEEDS-REVIEW
          a: 'అవును. ID ప్రూఫ్‌లు మరియు పేమెంట్ వివరాలు ఎన్‌క్రిప్ట్ చేయబడి మీ హాస్టల్ టీమ్‌కు మాత్రమే అందుబాటులో ఉంటాయి.', // NEEDS-REVIEW
        },
      ],
    },
    toolsRow: {
      title: 'హాస్టల్ ఓనర్లు & విద్యార్థుల కోసం ఉచిత టూల్స్', // NEEDS-REVIEW
      allLink: 'అన్ని ఉచిత టూల్స్ →', // NEEDS-REVIEW
      items: [
        {
          title: 'కరెంట్ బిల్లు స్ప్లిట్టర్', // NEEDS-REVIEW
          desc: 'రూమ్ సబ్-మీటర్ & AC బిల్లును సులభంగా పంచండి.', // NEEDS-REVIEW
          to: '/tools/electricity-bill-splitter',
        },
        {
          title: 'WhatsApp రిమైండర్ టూల్', // NEEDS-REVIEW
          desc: 'తెలుగు, తెంగ్లీష్ & ఇంగ్లీష్ అద్దె మెసేజ్‌లు.', // NEEDS-REVIEW
          to: '/tools/whatsapp-rent-reminder-generator',
        },
        {
          title: 'రూమ్‌మేట్ ఖర్చుల లెక్క', // NEEDS-REVIEW
          desc: 'Wi-Fi, నీరు & మెస్ ఖర్చులు స్పష్టంగా సర్దుబాటు.', // NEEDS-REVIEW
          to: '/tools/roommate-expense-splitter',
        },
      ],
    },
    mobileBar: {
      whatsapp: 'WhatsApp',
      callOrDemo: 'ఉచిత ట్రయల్', // NEEDS-REVIEW
    },
  },
};
