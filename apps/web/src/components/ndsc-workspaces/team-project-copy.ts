export function teamProjectCopy(locale: string) {
  if (locale.startsWith('zh')) {
    return {
      confirm: '转入后，团队成员可以只读查看项目文件、全部聊天和可回看的执行过程，并发表评论。',
      sync: '立即同步',
      syncFailed: '同步失败，请稍后重试。',
      update: '团队项目有新版本',
      refresh: '刷新版本',
      refreshing: '正在下载新版本…',
      updateFailed: '下载失败，仍在查看原版本。',
      openFailed: '无法打开团队项目，请稍后重试。',
      status: { waiting: '待同步', uploading: '同步中…', synced: '已同步', retrying: '等待重试',
        'needs-review': '未完成的执行未发布', 'authorization-required': '需要重新授权', failed: '同步失败' },
    };
  }
  return {
    confirm: 'Team members can view the project files, all chats and recorded activity, and leave comments. They cannot edit the project.',
    sync: 'Sync now',
    syncFailed: 'Could not sync. Try again.',
    update: 'A new team project version is available',
    refresh: 'Refresh version',
    refreshing: 'Downloading the new version…',
    updateFailed: 'Download failed. You are still viewing the previous version.',
    openFailed: 'Could not open the team project. Try again.',
    status: { waiting: 'Waiting to sync', uploading: 'Syncing…', synced: 'Synced', retrying: 'Waiting to retry',
      'needs-review': 'Unfinished run was not published', 'authorization-required': 'Authorization required', failed: 'Sync failed' },
  };
}
