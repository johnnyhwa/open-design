const labels = {
  invalidSource: { en: "Invalid update source. Contact your administrator.", zh: "更新源配置无效，请联系管理员。" },
  paused: { en: "No update is currently offered for this platform.", zh: "当前平台暂无可用更新。" },
  offline: { en: "Cannot reach the update service. Check the corporate network or VPN.", zh: "无法连接更新服务，请检查公司内网或 VPN。" },
  invalidFeed: { en: "Invalid update information. Contact your administrator.", zh: "更新信息异常，请联系管理员。" },
  checkAgain: { en: "Check again", zh: "重新检查" },
};

export function easyDesignUpdateLabel(key: keyof typeof labels, locale: string): string {
  return labels[key][locale.startsWith("zh") ? "zh" : "en"];
}
