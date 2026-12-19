const stableLabels: Readonly<Partial<Record<string, string>>> = {
  'zh-CN': '正式版',
  'zh-TW': '正式版',
  en: 'Stable',
};

export function easyDesignStableLabel(locale: string): string {
  return stableLabels[locale] ?? 'Stable';
}
