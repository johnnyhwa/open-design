export function neteaseAccountCopy(locale: string) {
  if (locale.toLowerCase().startsWith('zh')) {
    return {
      login: 'OpenID登录', account: 'OpenID', checking: '正在检查登录状态…',
      reopen: '打开授权页', logout: '退出 OpenID',
      denied: '授权已拒绝。', expired: '授权已过期，请重新登录。', unavailable: '暂时无法访问登录服务。', retry: '重试',
    };
  }
  return {
    login: 'Sign in with OpenID', account: 'OpenID', checking: 'Checking sign-in status…',
    reopen: 'Open approval page', logout: 'Sign out of OpenID',
    denied: 'Authorization was declined.', expired: 'Authorization expired. Sign in again.', unavailable: 'Sign-in is temporarily unavailable.', retry: 'Retry',
  };
}
