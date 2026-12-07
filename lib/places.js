// Location details that must never reach the AI, whoever's plant it is (same list as report_studio_ares
// src/report_studio_ares/places.py). Whole names only: single everyday words ("Power", "Water", "Torrent") are not here.

/** Indian states and union territories. */
export const STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar',
  'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Orissa',
  'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu',
  'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand',
  'Uttaranchal', 'West Bengal', 'Andaman and Nicobar Islands', 'Andaman & Nicobar',
  'Chandigarh', 'Dadra and Nagar Haveli', 'Daman and Diu', 'Daman & Diu',
  'Delhi', 'NCT of Delhi', 'Jammu and Kashmir', 'Jammu & Kashmir',
  'Ladakh', 'Lakshadweep', 'Puducherry', 'Pondicherry',
];

/** Electricity distribution companies and utilities, full names and abbreviations. */
export const UTILITIES = [
  'Dakshin Gujarat Vij Company', 'Madhya Gujarat Vij Company', 'Paschim Gujarat Vij Company', 'Uttar Gujarat Vij Company',
  'Gujarat Urja Vikas Nigam', 'Gujarat Energy Transmission Corporation', 'DGVCL', 'MGVCL',
  'PGVCL', 'UGVCL', 'GUVNL', 'GETCO',
  'GSECL', 'Torrent Power', 'Torrent Power Ltd', 'Adani Electricity Mumbai',
  'Adani Electricity', 'Tata Power Delhi Distribution', 'Tata Power Mumbai', 'Tata Power',
  'Maharashtra State Electricity Distribution', 'MSEDCL', 'MSEB', 'MahaVitaran',
  'BEST Undertaking', 'Bangalore Electricity Supply Company', 'BESCOM', 'MESCOM',
  'HESCOM', 'GESCOM', 'CESC Mysore', 'Tamil Nadu Generation and Distribution',
  'TANGEDCO', 'TNPDCL', 'TNEB', 'Kerala State Electricity Board',
  'KSEB', 'KSEBL', 'Andhra Pradesh Southern Power Distribution', 'APSPDCL',
  'APEPDCL', 'APCPDCL', 'TSSPDCL', 'TSNPDCL',
  'TGSPDCL', 'TGNPDCL', 'BSES Rajdhani', 'BSES Yamuna',
  'BSES', 'TPDDL', 'NDMC', 'Jaipur Vidyut Vitran Nigam',
  'Jodhpur Vidyut Vitran Nigam', 'Ajmer Vidyut Vitran Nigam', 'JVVNL', 'JdVVNL',
  'AVVNL', 'Uttar Pradesh Power Corporation', 'UPPCL', 'PVVNL',
  'MVVNL', 'DVVNL', 'PuVVNL', 'KESCO',
  'Punjab State Power Corporation', 'PSPCL', 'Haryana Vidyut Prasaran', 'UHBVN',
  'DHBVN', 'Uttarakhand Power Corporation', 'UPCL', 'Madhya Pradesh Paschim Kshetra Vidyut Vitaran',
  'MPPKVVCL', 'MPMKVVCL', 'MPPoKVVCL', 'West Bengal State Electricity Distribution',
  'WBSEDCL', 'CESC Limited', 'CESC', 'Odisha Power Distribution',
  'TPCODL', 'TPNODL', 'TPSODL', 'TPWODL',
  'OPTCL', 'GRIDCO', 'Bihar State Power', 'NBPDCL',
  'SBPDCL', 'Jharkhand Bijli Vitran Nigam', 'JBVNL', 'Chhattisgarh State Power Distribution',
  'CSPDCL', 'Himachal Pradesh State Electricity Board', 'HPSEBL', 'HPSEB',
  'Assam Power Distribution', 'APDCL', 'JKPDD', 'KPDCL',
  'JPDCL', 'Goa Electricity Department', 'NPCL', 'Noida Power Company',
  'Power Grid Corporation', 'PGCIL',
];

/** Industrial estates and development corporations. */
export const ESTATES = [
  'GIDC', 'MIDC', 'SIPCOT', 'RIICO',
  'SIDCO', 'SIDCUL', 'KIADB', 'KSSIDC',
  'KINFRA', 'HSIIDC', 'HSIDC', 'UPSIDC',
  'UPSIDA', 'APIIC', 'TSIIC', 'OIDC',
  'IDCO', 'HPSIDC', 'PSIEC', 'JSIIDC',
  'BIADA', 'WBIDC', 'SIICOP', 'GSIDC',
  'MPIDC', 'MPAKVN', 'CSIDC', 'SIDCL',
  'RSIDC',
];

export const PLACE_TERMS = [...STATES, ...ESTATES];
export const UTILITY_TERMS = UTILITIES;
