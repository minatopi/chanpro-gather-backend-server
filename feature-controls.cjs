'use strict';

const actionLabels = {
  'db-read-batch': 'タイムラインとデータの読み込み',
  'profile-read': 'プロフィールの閲覧',
  search: '検索',
  'post-read': '投稿の閲覧',
  'reply-list': '返信の閲覧',
  'reply-prefetch': '返信の先読み',
  'limited-post-list': '限定投稿の閲覧',
  'post-view': '閲覧数の記録',
  'post-delete': '投稿の削除',
  'reply-delete': '返信の削除',
  report: 'アカウント設定からの報告',
  'report-create': 'ユーザー・投稿の通報',
  'dm-list': 'DM一覧',
  'dm-get': 'DMの閲覧',
  'chat-history-list': 'チャット履歴',
  'chat-history-add': 'チャット送信',
  'chat-history-delete': 'チャットの削除',
  'chat-pins-save': 'チャットの固定',
  'notifications-read': '通知一覧',
  'notifications-cleanup': '通知の削除',
  'user-login-streak': 'ログインボーナス',
  'weekly-points': '週間ボーナス',
  'chat-points': 'チャットボーナス',
  'user-update': 'プロフィールの更新',
  'profile-music-save': 'プロフィール音楽',
  'user-settings': 'ユーザー設定の更新',
  'image-upload': '画像ファイルのアップロード',
  'image-register': 'チャット画像の登録'
};

const aiActionLabels = {
  ai_chat: { chat: 'AIへの質問', speech: 'AIの読み上げ', history: 'AI会話の閲覧', list: 'AI履歴一覧', delete: 'AI会話の削除', settings: 'AI設定の閲覧', 'save-settings': 'AI設定の保存' },
  ai_image: { image: 'AI画像生成・編集' },
  ai_upload: { upload: 'AIへの画像添付' }
};

const actionSetting = (action, prefix = '') => 'feature_action_' + prefix + action.replaceAll('-', '_');

function controlGroups(features, aiFeatures) {
  return [
    { label: 'サービスと認証', controls: [
      ['server_enabled', 'サービス全体'], ['login_enabled', 'ログイン'],
      ['admin_login_enabled', '管理者ログイン'], ['register_enabled', 'アカウント登録']
    ] },
    ...features.map(([id, label, actions]) => ({
      label,
      controls: [
        ['feature_' + id, label + '（全体）'],
        ...actions.map(action => [actionSetting(action), actionLabels[action] || label]),
        ...(id === 'stamp' ? [['feature_stamp_catalog', '旧スタンプ一覧API'], ['feature_stamp_send', 'スタンプ送信']] : []),
        ...(id === 'poll' ? [['feature_poll_create', 'アンケート付き投稿']] : [])
      ]
    })),
    ...aiFeatures.map(([id, label, actions]) => ({
      label,
      controls: [['feature_' + id, label + '（全体）'],
        ...actions.map(action => [actionSetting(action, 'ai_'), aiActionLabels[id][action]])]
    }))
  ];
}

module.exports = { actionSetting, controlGroups };
