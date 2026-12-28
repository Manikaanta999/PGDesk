export type SeoRegionGroup =
  | 'Andhra Pradesh'
  | 'Telangana'
  | 'South India'
  | 'West & Central India'
  | 'East & North India';

export interface SeoLocationGuide {
  slug: string;
  city: string;
  state: string;
  region: SeoRegionGroup;
  priority: 1 | 2 | 3;
  tagline: string;
  metaTitle: string;
  metaDescription: string;
  famousAreas: string[];
  collegesAndHubs: string[];
  ownerHighlight: string;
  seekerHighlight: string;
  typicalMonthlyRentRange: string;
}

export const SEO_REGION_ORDER: readonly SeoRegionGroup[] = [
  'Andhra Pradesh',
  'Telangana',
  'South India',
  'West & Central India',
  'East & North India',
] as const;

export const SEO_LOCATIONS: readonly SeoLocationGuide[] = [
  // Priority 1: Andhra Pradesh (Featured First — Guntur, Vijayawada & Major Hubs)
  {
    slug: 'guntur',
    city: 'Guntur',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Boys & Girls PGs + Hostel Management across Brodipet, Arundelpet & University Belts',
    metaTitle: 'Best Hostels & PGs in Guntur | Compare Locations, Rent & Ratings — PGMantra',
    metaDescription:
      'Find student hostels and PGs near Brodipet, Arundelpet, Vaddeswaram (KL University), Nagarjuna Nagar (ANU), and Vidyanagar in Guntur — or run your Guntur hostel digitally with PGMantra.',
    famousAreas: [
      'Brodipet',
      'Arundelpet',
      'Lakshmipuram',
      'Pattabhipuram',
      'Vidyanagar',
      'Vaddeswaram',
      'Nagarjuna Nagar',
      'Koretipadu',
      'Pedakakani',
    ],
    collegesAndHubs: [
      'KL University (Vaddeswaram)',
      'Acharya Nagarjuna University (ANU)',
      'RVR & JC College of Engineering',
      'Guntur Medical College',
      'Vignan University (Vadlamudi)',
      'Brodipet Coaching Centres',
    ],
    ownerHighlight:
      'Used around Brodipet and Vaddeswaram to replace paper ledgers with automated monthly rent reminders on WhatsApp, bed maps, and digital Aadhaar KYC.',
    seekerHighlight:
      'Compare Boys, Girls, and Co-Ed hostels with real vacant bed availability, Wi-Fi, homestyle Andhra mess, and transparent monthly sharing rent.',
    typicalMonthlyRentRange: '₹4,500 – ₹9,500 / month',
  },
  {
    slug: 'vijayawada',
    city: 'Vijayawada',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Coaching & Campus PGs across Benz Circle, Patamata, Gunadala & Amaravati Corridor',
    metaTitle: 'Best Hostels & PGs in Vijayawada (Benz Circle, SRM & VIT-AP) — PGMantra',
    metaDescription:
      'Discover Boys & Girls hostels near Benz Circle, Patamata, Gunadala, Poranki, Mangalagiri (SRM AP) and Amaravati (VIT-AP) in Vijayawada, or manage your hostel digitally on PGMantra.',
    famousAreas: [
      'Benz Circle',
      'Patamata',
      'Gunadala',
      'Poranki',
      'Moghalrajpuram',
      'Governorpet',
      'Gollapudi',
      'Mangalagiri',
      'Tadepalli',
    ],
    collegesAndHubs: [
      'SRM University AP (Mangalagiri)',
      'VIT-AP University (Amaravati)',
      'VR Siddhartha Engineering College',
      'PB Siddhartha College',
      'Andhra Loyola College (Gunadala)',
      'NTR Health University & Benz Circle Coaching',
    ],
    ownerHighlight:
      'Built for Vijayawada hostel groups running multi-branch Boys & Girls buildings across Benz Circle, Poranki, and Mangalagiri from one login.',
    seekerHighlight:
      'Browse verified AC/Non-AC sharing rooms close to Siddhartha, Loyola, SRM AP, and Benz Circle coaching institutes.',
    typicalMonthlyRentRange: '₹5,000 – ₹10,500 / month',
  },
  {
    slug: 'visakhapatnam',
    city: 'Visakhapatnam',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Student & IT Hostels across MVP Colony, Madhurawada, Rushikonda & Gajuwaka',
    metaTitle: 'Hostels & PGs in Visakhapatnam (MVP Colony, Madhurawada, AU) — PGMantra',
    metaDescription:
      'Search Boys & Girls PGs near MVP Colony, Madhurawada (GITAM), Rushikonda IT Park, Dwaraka Nagar, and Andhra University in Visakhapatnam on PGMantra.',
    famousAreas: [
      'MVP Colony',
      'Madhurawada',
      'Rushikonda',
      'Dwaraka Nagar',
      'Seethammadhara',
      'Gajuwaka',
      'Maddilapalem',
      'Siripuram',
    ],
    collegesAndHubs: [
      'Andhra University (AU)',
      'GITAM University (Rushikonda)',
      'Gayatri Vidya Parishad (Madhurawada)',
      'Rushikonda IT SEZ',
      'Anil Neerukonda Institute (Tagarapuvalasa)',
    ],
    ownerHighlight:
      'Manage coastal university and IT Park PG properties in Madhurawada and MVP Colony with automated WhatsApp reminders and expense tracking.',
    seekerHighlight:
      'Find quiet student PGs near AU & GITAM as well as working-professional hostels near Rushikonda and Maddilapalem.',
    typicalMonthlyRentRange: '₹5,500 – ₹11,500 / month',
  },
  {
    slug: 'tirupati',
    city: 'Tirupati',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'University & Medical PGs around SVU Campus, Tiruchanoor & Renigunta Road',
    metaTitle: 'Student Hostels & PGs in Tirupati (SVU, IIT, SVIMS Belt) — PGMantra',
    metaDescription:
      'Explore student hostels near SV University, Padmavathi Mahila University, SVIMS, and Renigunta Road in Tirupati, or digitize your Tirupati PG with PGMantra.',
    famousAreas: [
      'SVU Campus Road',
      'MR Palli',
      'Padmavathi Puram',
      'Tiruchanoor Road',
      'Renigunta Road',
      'KT Road',
      'Balaji Colony',
    ],
    collegesAndHubs: [
      'Sri Venkateswara University (SVU)',
      'Sri Padmavati Mahila Visvavidyalayam (SPMVV)',
      'IIT Tirupati & IISER Tirupati Corridor',
      'SVIMS Medical University',
      'Mohan Babu University (MBU)',
    ],
    ownerHighlight:
      'Track semester move-ins, security deposits, and Cash/UPI monthly rent cleanly across Tirupati student hostels.',
    seekerHighlight:
      'Browse safe Boys & Girls PGs near SVU, SPMVV, SVIMS, and MBU transit points.',
    typicalMonthlyRentRange: '₹4,500 – ₹9,000 / month',
  },
  {
    slug: 'rajahmundry',
    city: 'Rajahmundry',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'College & Coaching PGs in Danavaipeta, AV Appa Rao Road & Diwancheruvu',
    metaTitle: 'Hostels & PGs in Rajahmundry (Danavaipeta, Diwancheruvu) — PGMantra',
    metaDescription:
      'Find Boys & Girls PGs in Danavaipeta, Tilak Road, and Diwancheruvu (AKNU) in Rajahmundry — powered by PGMantra digital hostel register.',
    famousAreas: ['Danavaipeta', 'AV Appa Rao Road', 'Diwancheruvu', 'Morampudi', 'Tilak Road', 'VL Puram'],
    collegesAndHubs: ['Adikavi Nannaya University (AKNU)', 'GIET Engineering College', 'Government Arts College'],
    ownerHighlight: 'Simple smartphone register for Godavari belt hostel wardens and owners.',
    seekerHighlight: 'Safe residential PGs near coaching centres and university bus routes.',
    typicalMonthlyRentRange: '₹4,200 – ₹8,000 / month',
  },
  {
    slug: 'kakinada',
    city: 'Kakinada',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Engineering & Medical Hostels around JNTUK, Sarpavaram & Bhanugudi',
    metaTitle: 'Hostels & PGs in Kakinada (JNTUK, Sarpavaram, Bhanugudi) — PGMantra',
    metaDescription:
      'Discover student hostels near JNTUK Campus, Nagamalli Thota, Sarpavaram, and Rangaraya Medical College in Kakinada.',
    famousAreas: ['Nagamalli Thota', 'Sarpavaram Junction', 'Bhanugudi Junction', 'Rama Rao Peta', 'Vakalapudi'],
    collegesAndHubs: ['JNTUK University College of Engineering', 'Rangaraya Medical College', 'Aditya Colleges Belt'],
    ownerHighlight: 'Keep student admissions, parent phone numbers, and UPI receipts ready on mobile.',
    seekerHighlight: 'Walking-distance PGs around JNTUK and Bhanugudi coaching hubs.',
    typicalMonthlyRentRange: '₹4,500 – ₹8,500 / month',
  },
  {
    slug: 'nellore',
    city: 'Nellore',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Coaching & Medical Hostels in Dargamitta, Magunta Layout & Vedayapalem',
    metaTitle: 'Hostels & PGs in Nellore (Dargamitta, Magunta Layout) — PGMantra',
    metaDescription:
      'Browse student PGs near Dargamitta, Magunta Layout, Pogathota, and Narayana Medical College in Nellore.',
    famousAreas: ['Dargamitta', 'Magunta Layout', 'Vedayapalem', 'Pogathota', 'Muthukur Road'],
    collegesAndHubs: ['Vikrama Simhapuri University', 'Narayana Medical & Engineering Colleges', 'Dargamitta Coaching Area'],
    ownerHighlight: 'Replace manual rent notebooks with instant due lists and repair tracking.',
    seekerHighlight: 'Clean Boys and Girls hostels in residential Nellore neighbourhoods.',
    typicalMonthlyRentRange: '₹4,000 – ₹8,000 / month',
  },
  {
    slug: 'kurnool',
    city: 'Kurnool',
    state: 'Andhra Pradesh',
    region: 'Andhra Pradesh',
    priority: 1,
    tagline: 'Rayalaseema Student PGs in Budhawarapet, Nandyal Checkpost & Camp Road',
    metaTitle: 'Hostels & PGs in Kurnool (Camp Road, Budhawarapet) — PGMantra',
    metaDescription:
      'Search Boys & Girls PGs near Kurnool Medical College, IIITDM, Camp Road, and Nandyal Checkpost.',
    famousAreas: ['Camp Road', 'Budhawarapet', 'Nandyal Checkpost', 'B. Camp', 'Santosh Nagar'],
    collegesAndHubs: ['Kurnool Medical College', 'IIITDM Kurnool', 'G. Pulla Reddy Engineering College (GPREC)'],
    ownerHighlight: 'Built for Rayalaseema hostel owners who want clarity on every bed and fee.',
    seekerHighlight: 'Student-friendly accommodation near medical and engineering campuses.',
    typicalMonthlyRentRange: '₹4,000 – ₹7,800 / month',
  },

  // Priority 2: Telangana
  {
    slug: 'hyderabad',
    city: 'Hyderabad',
    state: 'Telangana',
    region: 'Telangana',
    priority: 2,
    tagline: 'IT & Coaching PGs in Ameerpet, Madhapur, KPHB, Dilsukhnagar & Gachibowli',
    metaTitle: 'Hostels & PGs in Hyderabad (Ameerpet, Madhapur, KPHB, Dilsukhnagar) — PGMantra',
    metaDescription:
      'Find Boys, Girls & Co-Living PGs in Ameerpet, Madhapur, Gachibowli, Kukatpally (KPHB), Dilsukhnagar, and Tarnaka — or manage your Hyderabad hostel with PGMantra.',
    famousAreas: [
      'Ameerpet',
      'Madhapur',
      'Kukatpally (KPHB)',
      'Dilsukhnagar',
      'Gachibowli',
      'Kondapur',
      'Tarnaka',
      'Narayanguda',
      'SR Nagar',
    ],
    collegesAndHubs: [
      'JNTUH (Kukatpally)',
      'Osmania University (Tarnaka)',
      'HITEC City & DLF Cyber City',
      'Ameerpet Software Training Hub',
      'Dilsukhnagar & Ashok Nagar Exam Coaching',
    ],
    ownerHighlight:
      'Scale from a 30-bed hostel in Ameerpet or Dilsukhnagar to multi-building PGs in Madhapur and Kondapur with GST receipts and WhatsApp automation.',
    seekerHighlight:
      'Search hostels by metro corridor, IT park proximity, and verified sharing availability.',
    typicalMonthlyRentRange: '₹6,000 – ₹14,500 / month',
  },
  {
    slug: 'warangal',
    city: 'Warangal',
    state: 'Telangana',
    region: 'Telangana',
    priority: 2,
    tagline: 'Campus PGs near NIT Warangal (Kazipet), Hanamkonda & Kakatiya University',
    metaTitle: 'Hostels & PGs in Warangal & Hanamkonda (NIT Kazipet, KU) — PGMantra',
    metaDescription:
      'Browse student hostels near NIT Warangal, Kazipet, Subedari (Hanamkonda), and Kakatiya University.',
    famousAreas: ['Kazipet', 'Subedari (Hanamkonda)', 'Nakkalagutta', 'Vidyaranyapuri', 'Naimnagar'],
    collegesAndHubs: ['NIT Warangal', 'Kakatiya University', 'Kakatiya Medical College (KMC)'],
    ownerHighlight: 'Simple online rent collection and bed visibility for Hanamkonda & Kazipet hostels.',
    seekerHighlight: 'Affordable student rooms near NIT Warangal and Kakatiya campuses.',
    typicalMonthlyRentRange: '₹4,500 – ₹8,800 / month',
  },

  // Priority 3: Pan-India Coverage (South to North India)
  {
    slug: 'bengaluru',
    city: 'Bengaluru',
    state: 'Karnataka',
    region: 'South India',
    priority: 3,
    tagline: 'PGs & Hostels across BTM Layout, Koramangala, Marathahalli, Electronic City & Yelahanka',
    metaTitle: 'PGs & Hostels in Bengaluru (BTM, Koramangala, Marathahalli) — PGMantra',
    metaDescription:
      'Find Boys, Girls & Co-Living PGs across BTM Layout, Koramangala, Marathahalli, Electronic City, HSR, and Mathikere in Bengaluru — managed cleanly with PGMantra.',
    famousAreas: ['BTM Layout', 'Koramangala', 'Marathahalli', 'Electronic City', 'HSR Layout', 'Yelahanka', 'Mathikere'],
    collegesAndHubs: ['Christ University', 'MS Ramaiah (MSRIT)', 'RV College / PES University', 'Manyata & Outer Ring Road Tech Parks'],
    ownerHighlight: 'Automate high-turnover Bengaluru PG rent cycles, security deposits, and UPI approvals.',
    seekerHighlight: 'Browse verified PG rooms near tech corridors and colleges.',
    typicalMonthlyRentRange: '₹7,000 – ₹16,000 / month',
  },
  {
    slug: 'chennai',
    city: 'Chennai',
    state: 'Tamil Nadu',
    region: 'South India',
    priority: 3,
    tagline: 'Student & IT Hostels across Velachery, T. Nagar, Guindy, Adyar & OMR',
    metaTitle: 'Hostels & PGs in Chennai (Velachery, OMR, Guindy, Adyar) — PGMantra',
    metaDescription:
      'Search Boys & Girls PGs across Velachery, OMR Sholinganallur, Guindy, Adyar, and Anna Nagar in Chennai on PGMantra.',
    famousAreas: ['Velachery', 'OMR Sholinganallur', 'Guindy', 'T. Nagar', 'Adyar', 'Anna Nagar', 'Tambaram'],
    collegesAndHubs: ['Anna University / CEG', 'IIT Madras Belt', 'SRM Kattankulathur', 'Tidel Park & OMR IT Corridor'],
    ownerHighlight: 'Manage single or multi-branch Chennai mansions and PGs effortlessly.',
    seekerHighlight: 'Discover clean student and IT working hostels across Chennai.',
    typicalMonthlyRentRange: '₹6,000 – ₹13,500 / month',
  },
  {
    slug: 'coimbatore',
    city: 'Coimbatore',
    state: 'Tamil Nadu',
    region: 'South India',
    priority: 3,
    tagline: 'College & Tech Hostels across Peelamedu, Gandhipuram & Saravanampatti',
    metaTitle: 'Hostels & PGs in Coimbatore (Peelamedu, Gandhipuram, Saravanampatti) — PGMantra',
    metaDescription:
      'Find student PGs near PSG Tech (Peelamedu), Gandhipuram, and Saravanampatti CHIL SEZ in Coimbatore.',
    famousAreas: ['Peelamedu', 'Gandhipuram', 'Saravanampatti', 'RS Puram', 'Singanallur'],
    collegesAndHubs: ['PSG College of Technology', 'Coimbatore Institute of Technology (CIT)', 'KCT & Tidel Park'],
    ownerHighlight: 'Built for Peelamedu and Saravanampatti hostel operators.',
    seekerHighlight: 'Reliable student hostels with transparent monthly pricing.',
    typicalMonthlyRentRange: '₹5,000 – ₹10,500 / month',
  },
  {
    slug: 'kochi',
    city: 'Kochi',
    state: 'Kerala',
    region: 'South India',
    priority: 3,
    tagline: 'IT & Campus Hostels around Kakkanad (Infopark), Kalamassery & Edappally',
    metaTitle: 'Hostels & PGs in Kochi (Kakkanad, Kalamassery, Edappally) — PGMantra',
    metaDescription:
      'Search Boys & Girls hostels near Infopark Kakkanad, CUSAT Kalamassery, and Edappally in Kochi.',
    famousAreas: ['Kakkanad', 'Kalamassery', 'Edappally', 'Palarivattom', 'Kaloor'],
    collegesAndHubs: ['CUSAT (Kalamassery)', 'Infopark & SmartCity Kakkanad', 'Model Engineering College'],
    ownerHighlight: 'Track student and Infopark professional stays cleanly without paper logs.',
    seekerHighlight: 'Browse metro-accessible hostels across Kakkanad and Ernakulam.',
    typicalMonthlyRentRange: '₹5,500 – ₹11,500 / month',
  },
  {
    slug: 'pune',
    city: 'Pune',
    state: 'Maharashtra',
    region: 'West & Central India',
    priority: 3,
    tagline: 'University & IT PGs in Kothrud, Hinjewadi, Viman Nagar, Wakad & Shivajinagar',
    metaTitle: 'Hostels & PGs in Pune (Kothrud, Hinjewadi, Viman Nagar, Wakad) — PGMantra',
    metaDescription:
      'Browse student hostels and PGs in Kothrud, Hinjewadi IT Park, Viman Nagar, Wakad, and Sadashiv Peth in Pune.',
    famousAreas: ['Kothrud', 'Hinjewadi', 'Viman Nagar', 'Wakad', 'Shivajinagar', 'Sadashiv Peth', 'Karve Nagar'],
    collegesAndHubs: ['MIT-WPU (Kothrud)', 'COEP & Fergusson College', 'Symbiosis (Viman Nagar)', 'Hinjewadi Phase 1–3 IT Park'],
    ownerHighlight: 'Digital agreements, police-verification-ready KYC storage, and automated UPI tracking.',
    seekerHighlight: 'Trusted student and IT PGs near major Pune campuses.',
    typicalMonthlyRentRange: '₹6,500 – ₹14,500 / month',
  },
  {
    slug: 'mumbai',
    city: 'Mumbai',
    state: 'Maharashtra',
    region: 'West & Central India',
    priority: 3,
    tagline: 'Student & Working PGs across Andheri, Powai, Dadar, Bandra & Vashi',
    metaTitle: 'PGs & Hostels in Mumbai & Navi Mumbai (Andheri, Powai, Vashi) — PGMantra',
    metaDescription:
      'Explore Boys & Girls PGs across Andheri, Powai, Dadar, Thane, and Vashi Navi Mumbai — or manage high-density rooms on PGMantra.',
    famousAreas: ['Andheri West', 'Andheri East', 'Powai', 'Vile Parle', 'Dadar', 'Vashi', 'Thane West'],
    collegesAndHubs: ['IIT Bombay (Powai)', 'NMIMS & Mithibai (Vile Parle)', 'VJTI (Matunga)'],
    ownerHighlight: 'Designed for dense urban hostels tracking per-bed deposits and pro-rata rent.',
    seekerHighlight: 'Compare verified sharing hostels along Western, Central, and Harbour lines.',
    typicalMonthlyRentRange: '₹9,500 – ₹22,000 / month',
  },
  {
    slug: 'ahmedabad',
    city: 'Ahmedabad',
    state: 'Gujarat',
    region: 'West & Central India',
    priority: 3,
    tagline: 'Student Hostels & PGs in Navrangpura, Vastrapur, SG Highway & Bopal',
    metaTitle: 'Hostels & PGs in Ahmedabad (Navrangpura, Vastrapur, SG Highway) — PGMantra',
    metaDescription:
      'Search Boys & Girls PGs near Navrangpura University area, Vastrapur, and SG Highway in Ahmedabad.',
    famousAreas: ['Navrangpura', 'Vastrapur', 'SG Highway', 'Satellite', 'Bopal', 'Paldi'],
    collegesAndHubs: ['Gujarat University', 'CEPT & LD Engineering', 'Nirma University Belt', 'IIM Ahmedabad Road'],
    ownerHighlight: 'Effortless bed inventory and transparent student ledger management.',
    seekerHighlight: 'Clean vegetarian-friendly PGs around Navrangpura and Vastrapur.',
    typicalMonthlyRentRange: '₹6,000 – ₹13,000 / month',
  },
  {
    slug: 'indore',
    city: 'Indore',
    state: 'Madhya Pradesh',
    region: 'West & Central India',
    priority: 3,
    tagline: 'Coaching & College Hostels in Bhawarkua, Vijay Nagar & Geeta Bhawan',
    metaTitle: 'Hostels & PGs in Indore (Bhawarkua, Vijay Nagar, Palasia) — PGMantra',
    metaDescription:
      'Find student hostels and coaching PGs in Bhawarkua, Vijay Nagar, and Geeta Bhawan in Indore.',
    famousAreas: ['Bhawarkua', 'Vijay Nagar', 'Geeta Bhawan', 'Palasia', 'Annapurna'],
    collegesAndHubs: ['DAVV Campus', 'Bhawarkua MPPSC & JEE Coaching Belt', 'SGSITS'],
    ownerHighlight: 'Stop losing track of student dues across batches and floors.',
    seekerHighlight: 'Budget-friendly hostels in Indore coaching and IT neighbourhoods.',
    typicalMonthlyRentRange: '₹4,800 – ₹9,800 / month',
  },
  {
    slug: 'bhubaneswar',
    city: 'Bhubaneswar',
    state: 'Odisha',
    region: 'East & North India',
    priority: 3,
    tagline: 'Engineering & Coaching PGs in Patia (KIIT), Khandagiri & Saheed Nagar',
    metaTitle: 'Hostels & PGs in Bhubaneswar (Patia KIIT, Khandagiri, Saheed Nagar) — PGMantra',
    metaDescription:
      'Browse student PGs near Patia (KIIT), SOA Khandagiri, CET, and Saheed Nagar in Bhubaneswar.',
    famousAreas: ['Patia', 'Khandagiri', 'Saheed Nagar', 'Jayadev Vihar', 'Chandrasekharpur'],
    collegesAndHubs: ['KIIT University (Patia)', 'SOA / ITER (Khandagiri)', 'Utkal University & Infocity'],
    ownerHighlight: 'Built for Odisha coaching and university hostel operators.',
    seekerHighlight: 'Student hostels near Patia, Infocity, and Utkal University.',
    typicalMonthlyRentRange: '₹4,500 – ₹9,500 / month',
  },
  {
    slug: 'kolkata',
    city: 'Kolkata',
    state: 'West Bengal',
    region: 'East & North India',
    priority: 3,
    tagline: 'Student & Tech PGs across Salt Lake Sector V, New Town & Jadavpur',
    metaTitle: 'Hostels & PGs in Kolkata (Salt Lake Sector V, New Town, Jadavpur) — PGMantra',
    metaDescription:
      'Find Boys & Girls PGs in Salt Lake Sector V, New Town, Jadavpur, and Park Circus in Kolkata.',
    famousAreas: ['Salt Lake Sector V', 'New Town', 'Jadavpur', 'College Street', 'Ballygunge'],
    collegesAndHubs: ['Jadavpur University', 'Presidency & Calcutta University', 'Sector V IT Hub & Techno India'],
    ownerHighlight: 'Keep rent receipts, staff expenses, and complaints organized cleanly.',
    seekerHighlight: 'Safe student and IT stays across Salt Lake and South Kolkata.',
    typicalMonthlyRentRange: '₹5,500 – ₹12,000 / month',
  },
  {
    slug: 'jaipur',
    city: 'Jaipur',
    state: 'Rajasthan',
    region: 'East & North India',
    priority: 3,
    tagline: 'University & Coaching Hostels in Gopalpura Bypass, Malviya Nagar & Pratap Nagar',
    metaTitle: 'Hostels & PGs in Jaipur (Gopalpura, Malviya Nagar, Pratap Nagar) — PGMantra',
    metaDescription:
      'Explore student hostels near Gopalpura Bypass coaching hubs, MNIT Malviya Nagar, and Pratap Nagar in Jaipur.',
    famousAreas: ['Gopalpura Bypass', 'Malviya Nagar', 'Pratap Nagar', 'Mansarovar', 'Jagatpura'],
    collegesAndHubs: ['MNIT Jaipur', 'Rajasthan University (JLN Marg)', 'Gopalpura Coaching Hub'],
    ownerHighlight: 'Run multi-building coaching hostels with clear room and WhatsApp tracking.',
    seekerHighlight: 'Clean Boys and Girls PGs close to Gopalpura and MNIT.',
    typicalMonthlyRentRange: '₹5,000 – ₹10,500 / month',
  },
  {
    slug: 'delhi-ncr',
    city: 'Delhi NCR',
    state: 'Delhi / UP / Haryana',
    region: 'East & North India',
    priority: 3,
    tagline: 'Student & IT Hostels across North Campus, Mukherjee Nagar, Laxmi Nagar, Noida & Gurugram',
    metaTitle: 'Hostels & PGs in Delhi NCR (North Campus, Mukherjee Nagar, Noida, Gurugram) — PGMantra',
    metaDescription:
      'Search Boys & Girls hostels in Delhi North Campus, Mukherjee Nagar, Laxmi Nagar, Noida Sector 62, and Gurugram on PGMantra.',
    famousAreas: [
      'Mukherjee Nagar',
      'North Campus (Vijay Nagar / Kamla Nagar)',
      'Laxmi Nagar',
      'Old Rajinder Nagar',
      'Noida Sector 62',
      'Gurugram DLF Phase 3 / Sector 49',
    ],
    collegesAndHubs: ['University of Delhi North Campus', 'UPSC / CA Coaching Belts', 'Noida Sec 62 & Gurugram Cyber City'],
    ownerHighlight: 'Digitize high-occupancy North Campus, ORN, and NCR hostel operations reliably.',
    seekerHighlight: 'Verified student and corporate PG beds across Delhi, Noida, and Gurugram.',
    typicalMonthlyRentRange: '₹7,000 – ₹17,500 / month',
  },
  {
    slug: 'kota',
    city: 'Kota',
    state: 'Rajasthan',
    region: 'East & North India',
    priority: 3,
    tagline: 'NEET & JEE Student Hostels in Vigyan Nagar, Talwandi, Landmark City & Jawahar Nagar',
    metaTitle: 'Student Hostels & PGs in Kota (Talwandi, Vigyan Nagar, Landmark City) — PGMantra',
    metaDescription:
      'Find coaching student hostels in Talwandi, Vigyan Nagar, Jawahar Nagar, and Landmark City Kunhari in Kota — managed with PGMantra.',
    famousAreas: ['Talwandi', 'Vigyan Nagar', 'Jawahar Nagar', 'Landmark City (Kunhari)', 'Mahaveer Nagar', 'Rajeev Gandhi Nagar'],
    collegesAndHubs: [
      'Indra Vihar & Rajeev Gandhi Nagar Coaching Zone',
      'Landmark City (Kunhari) Campus Belt',
      'Rajasthan Technical University (RTU Kota)',
    ],
    ownerHighlight: 'Handle parent communications, fee receipts, and move-out clearance fast during admission season.',
    seekerHighlight: 'Safe, warden-monitored coaching hostels near Kota study zones.',
    typicalMonthlyRentRange: '₹6,000 – ₹13,000 / month',
  },
  {
    slug: 'chandigarh',
    city: 'Chandigarh',
    state: 'Chandigarh / Mohali',
    region: 'East & North India',
    priority: 3,
    tagline: 'Student & IT PGs across Sector 15, Sector 34, Sector 22 & Mohali IT City',
    metaTitle: 'PGs & Hostels in Chandigarh & Mohali (Sector 15, Sector 34) — PGMantra',
    metaDescription:
      'Browse Boys & Girls PGs in Sector 15, Sector 22, Sector 34, and Mohali near Panjab University and Chandigarh coaching hubs.',
    famousAreas: ['Sector 15', 'Sector 22', 'Sector 34', 'Sector 36', 'Mohali Phase 7 / IT City'],
    collegesAndHubs: ['Panjab University (Sector 14)', 'PEC Chandigarh', 'Mohali IT Park'],
    ownerHighlight: 'Track rooms, security deposits, and repair requests on mobile.',
    seekerHighlight: 'Find clean university-area PGs across Chandigarh and Mohali.',
    typicalMonthlyRentRange: '₹6,000 – ₹13,000 / month',
  },
  {
    slug: 'lucknow',
    city: 'Lucknow',
    state: 'Uttar Pradesh',
    region: 'East & North India',
    priority: 3,
    tagline: 'Student Hostels in Aliganj, Hazratganj, Gomti Nagar & Kapoorthala',
    metaTitle: 'Hostels & PGs in Lucknow (Aliganj, Gomti Nagar, Kapoorthala) — PGMantra',
    metaDescription:
      'Discover Boys & Girls PGs in Aliganj, Kapoorthala, Gomti Nagar, and University Road in Lucknow.',
    famousAreas: ['Aliganj', 'Kapoorthala', 'Gomti Nagar', 'Hazratganj', 'Indira Nagar'],
    collegesAndHubs: ['Lucknow University', 'IET Lucknow', 'Kapoorthala & Aliganj Coaching Area'],
    ownerHighlight: 'Eliminate rent register errors and track student maintenance smoothly.',
    seekerHighlight: 'Safe residential hostels near Lucknow coaching and college zones.',
    typicalMonthlyRentRange: '₹4,800 – ₹10,000 / month',
  },
  {
    slug: 'patna',
    city: 'Patna',
    state: 'Bihar',
    region: 'East & North India',
    priority: 3,
    tagline: 'Competitive Exam & College Hostels in Boring Road, Kankarbagh & Bazar Samiti',
    metaTitle: 'Hostels & PGs in Patna (Boring Road, Kankarbagh, Bazar Samiti) — PGMantra',
    metaDescription:
      'Search Boys & Girls hostels near Boring Road, Kankarbagh, Ashok Rajpath, and Bazar Samiti in Patna.',
    famousAreas: ['Boring Road', 'Kankarbagh', 'Bazar Samiti', 'Ashok Rajpath', 'Rajendra Nagar'],
    collegesAndHubs: ['NIT Patna', 'Patna University', 'Boring Road & Bazar Samiti Coaching Hub'],
    ownerHighlight: 'Simple digital student register for Patna coaching hostels.',
    seekerHighlight: 'Affordable study-focused hostels near major Patna coaching hubs.',
    typicalMonthlyRentRange: '₹4,000 – ₹8,500 / month',
  },
] as const;

export function findSeoLocationBySlug(slug: string | undefined): SeoLocationGuide | null {
  if (!slug) return null;
  const normalized = slug.trim().toLowerCase();
  return SEO_LOCATIONS.find((loc) => loc.slug === normalized) ?? null;
}

export function getSeoLocationsByRegion(): Array<{ region: SeoRegionGroup; items: SeoLocationGuide[] }> {
  return SEO_REGION_ORDER.map((region) => ({
    region,
    items: SEO_LOCATIONS.filter((loc) => loc.region === region),
  }));
}
