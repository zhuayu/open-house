export const referralEntryCopy: Record<string, readonly [string, string]> = {
  'zh-CN': ['邀请好友获重置卡', '首订后，双方各得 1 张'],
  'zh-TW': ['邀請好友獲得重設卡', '首次訂閱後，雙方各得 1 張'],
  id: ['Bagikan Vela Cloud', 'Dapatkan kartu reset'],
  fa: ['Vela Cloud را به اشتراک بگذارید', 'کارت بازنشانی بگیرید'],
  ar: ['شارك Vela Cloud', 'احصل على بطاقات إعادة الضبط'],
  pl: ['Udostępnij Vela Cloud', 'Zdobądź karty resetowania'],
  hu: ['Oszd meg az Vela Cloudt', 'Szerezz visszaállító kártyákat'],
  uk: ['Поділіться Vela Cloud', 'Отримуйте картки скидання'],
  tr: ['Vela Cloud’ı paylaş', 'Sıfırlama kartları kazan'],
  th: ['แชร์ Vela Cloud', 'รับการ์ดรีเซ็ต'],
  it: ['Condividi Vela Cloud', 'Ottieni carte di ripristino'],
  en: ['Share Vela Cloud', 'Earn reset cards'],
  pt: ['Partilhe Vela Cloud', 'Ganhe cartões reset'],
  es: ['Comparte Vela Cloud', 'Gana tarjetas reset'],
  ru: ['Делись Vela Cloud', 'Получи карту сброса'],
  fr: ['Partager Vela Cloud', 'Cartes reset offertes'],
  ko: ['Vela Cloud 공유', '초대로 초기화 카드'],
  de: ['Vela Cloud teilen', 'Reset-Karten erhalten'],
  ja: ['友達を招待して特典獲得', '利用枠リセット特典をプレゼント'],
};
export function getReferralEntryCopy(locale: string): readonly [string, string] {
  return referralEntryCopy[locale] ?? referralEntryCopy[locale.split('-')[0] ?? ''] ?? ['Share Vela Cloud', 'Earn reset cards'];
}
