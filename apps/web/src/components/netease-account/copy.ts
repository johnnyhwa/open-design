export function neteaseAccountCopy(locale: string) {
  if (locale.toLowerCase().startsWith('zh')) {
    return {
      login: '网易账号登录', account: '网易账号', checking: '正在检查登录状态…', waiting: '等待浏览器授权',
      code: '校验码', reopen: '打开授权页', cancel: '取消', logout: '退出网易账号',
      denied: '授权已拒绝。', expired: '授权已过期，请重新登录。', unavailable: '暂时无法访问登录服务。', retry: '重试',
    };
  }
  return {
    login: 'Sign in with NetEase', account: 'NetEase account', checking: 'Checking sign-in status…', waiting: 'Waiting for browser approval',
    code: 'Verification code', reopen: 'Open approval page', cancel: 'Cancel', logout: 'Sign out of NetEase',
    denied: 'Authorization was declined.', expired: 'Authorization expired. Sign in again.', unavailable: 'Sign-in is temporarily unavailable.', retry: 'Retry',
  };
}
