# Discord OAuth限定アカウント登録

Discord Botを使わず、Discord OAuthでサーバー所属とロールを確認してから
Docmostアカウントを作成できます。管理者は複数の「DiscordサーバーID＋ロール条件」
を登録でき、いずれかの条件に一致した人だけが登録できます。1つの条件には複数の
ロールIDを設定し、ORまたはANDで判定できます。

## 1. Discord Applicationを作成

1. [Discord Developer Portal](https://discord.com/developers/applications)で
   New Applicationを選びます。
2. OAuth2画面でClient IDとClient Secretを確認します。
3. Redirectsへ、Docmostの管理画面に表示される「Discord OAuthコールバックURL」を
   文字列が完全に一致するよう登録します。

通常は次の形式です。

    https://docmost.example.com/api/auth/discord-registration/callback

Botの作成やサーバーへのBot追加は必要ありません。

## 2. Docmostへ認証情報を設定

Docmostコンテナの環境変数へ次を追加します。

    DISCORD_OAUTH_CLIENT_ID=DiscordのClient ID
    DISCORD_OAUTH_CLIENT_SECRET=DiscordのClient Secret

`APP_URL`は、利用者がブラウザで開くHTTPSのDocmost URLにしてください。変更後は
Docmostコンテナを再作成します。

    docker compose up -d --force-recreate docmost

Client SecretはGitへコミットせず、サーバーの`.env`やシークレット管理機能にだけ
保存してください。

## 3. 許可条件を登録

Docmostへ管理者またはオーナーでログインし、設定の「Discord登録」を開きます。
表示名、DiscordサーバーID、1～10個のDiscordロールIDを入力して許可設定を
追加します。ロールIDは入力するたびにEnterキーを押してください。
表示名は用途を限定しない管理用の名前です。会社、学校、チーム、コミュニティなど、
利用する組織に合わせて自由に設定できます。

DiscordのIDは、Discordのユーザー設定で開発者モードを有効にした後、対象の
サーバーまたはロールを右クリックして「IDをコピー」で取得できます。

- 「いずれか（OR）」は、指定したロールを1つ以上持つ人を許可します。
- 「すべて（AND）」は、指定したロールをすべて持つ人だけを許可します。
- 複数サーバーを許可する場合は、サーバーごとに許可設定を追加します。
- 複数の許可設定同士はORです。どれか1つの設定に一致すれば登録できます。
- 許可設定をすべて削除すると、Discordからの新規登録は停止します。

## 4. 登録を確認

ログイン画面に「Discordでアカウントを作成」が表示されます。利用者がDiscordで
認証すると、`identify`、`email`、`guilds.members.read`の権限を使い、サーバー所属と
ロールを確認します。

条件を満たす場合だけ名前とパスワードの設定画面へ進みます。メールアドレスは
Discordで確認済みのアドレスを使用し、作成されるDocmostユーザーは通常メンバーに
固定されます。

## セキュリティ仕様

- OAuthのstateと登録トークンは暗号学的乱数で生成します。
- データベースにはトークン本体ではなくSHA-256ハッシュだけを保存します。
- 認証開始時のブラウザーのCookieと結び付けて、別のブラウザーでの手続き完了を拒否します。
- 登録手続きは10分で失効し、1回だけ使用できます。
- 1つのDiscordアカウントから作成できるDocmostアカウントは、ワークスペースごとに
  1つです。
- Discord側で確認済みのメールアドレスが必要です。
- OAuth開始、確認、登録APIには試行回数制限があります。

この機能は登録時点の所属を確認します。Discordから脱退した人やロールを失った人の
既存Docmostアカウントを自動停止する機能は含まれていません。

## ページ共有にDiscord認証を使う

アカウント登録とは別に、ページの共有で「Discord」を選択すると、Docmostアカウントを
作成せずに、許可したDiscordサーバーのメンバーや個別ユーザーだけが閲覧できます。
同じDiscord ApplicationのOAuth2 Redirectsに、次のURLも追加してください。

    https://docmost.example.com/api/shares/discord/callback

実際にアクセスするDocmostのHTTPS URLに変更し、完全に一致させてください。
既存の`DISCORD_OAUTH_CLIENT_ID`と`DISCORD_OAUTH_CLIENT_SECRET`を利用します。

- サーバーIDとユーザーIDは合計1～10個を設定できます。いずれか1つの条件への一致で許可されます。
- ユーザーIDだけの設定では`identify`、サーバー所属の確認には`guilds.members.read`も使用します。
- 閲覧許可は発行から15分で失効し、再度Discord認証が必要です。ページの許可条件を変更すると、以前の許可は無効になります。
- DocmostのアプリケーションログではOAuthコールバックの認証コードを除去し、Discordのアクセストークンも保存しません。リバースプロキシのアクセスログにもコールバックのクエリが残らないように設定してください。
- 所属を確認する機能であり、許可された利用者が閲覧した内容をコピーすることまでは防げません。
