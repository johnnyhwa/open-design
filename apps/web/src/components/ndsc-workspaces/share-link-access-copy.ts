export function ndscShareLinkAccessCopy(locale: string): string {
  if (locale === 'zh-TW') {
    return '持有連結的人無需登入即可查看稿件和評論。連結可轉傳，發表評論需要登入 OpenID。停止分享即可撤銷連結存取。';
  }
  if (locale.startsWith('zh')) {
    return '持有链接的人无需登录即可查看稿件和评论。链接可转发，发表评论需要登录 OpenID。停止分享即可撤销链接访问。';
  }
  return 'Anyone with the link can view this draft and its comments without signing in. The link can be forwarded. Sign in with OpenID to comment. Stop sharing to revoke access.';
}
