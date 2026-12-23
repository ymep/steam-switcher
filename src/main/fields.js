'use strict';

/**
 * Описание 19 полей формата аккаунта. Порядок массива = порядок полей в строке
 * `{login}:{password}:...:{2fa}`.
 */
const FIELD_GROUPS = [
  { id: 'steam', label: 'Доступ к Steam', description: 'Логин и пароль от аккаунта Steam' },
  { id: 'email', label: 'Почта и восстановление', description: 'Почтовые ящики, пароли и секретный ответ' },
  { id: 'profile', label: 'Профиль и ссылки', description: 'SteamID, ник, ссылки на профиль, лоты и маркет' },
  { id: 'guard', label: 'Steam Guard / SDA', description: 'Shared secret, файл maFile и данные 2FA' },
];

const FIELD_DEFS = [
  {
    key: 'login', format: 'login', label: 'Логин Steam', group: 'steam', required: true, secret: false,
    placeholder: 'account_name', hint: 'Имя аккаунта для входа в Steam',
  },
  {
    key: 'password', format: 'password', label: 'Пароль Steam', group: 'steam', secret: true,
    placeholder: 'Пароль от аккаунта', hint: 'Используется при входе через Steam',
  },
  {
    key: 'email', format: 'email', label: 'Email', group: 'email', secret: false,
    placeholder: 'mail@example.com',
  },
  {
    key: 'emailPassword', format: 'email_password', label: 'Пароль почты', group: 'email', secret: true,
    placeholder: 'Пароль от email',
  },
  {
    key: 'oldEmailPassword', format: 'old_email_password', label: 'Старый пароль почты', group: 'email', secret: true,
    placeholder: 'Прежний пароль почты',
  },
  {
    key: 'securityAnswer', format: 'security_answer', label: 'Секретный ответ', group: 'email', secret: true,
    placeholder: 'Ответ на секретный вопрос',
  },
  {
    key: 'recoveryEmail', format: 'recovery_email', label: 'Резервная почта', group: 'email', secret: false,
    placeholder: 'recovery@example.com',
  },
  {
    key: 'recoveryEmailPassword', format: 'recovery_email_password', label: 'Пароль резервной почты', group: 'email', secret: true,
    placeholder: 'Пароль от резервной почты',
  },
  {
    key: 'itemId', format: 'item_id', label: 'Item ID', group: 'profile', secret: false,
    placeholder: 'ID предмета или лота',
  },
  {
    key: 'marketLink', format: 'market_link', label: 'Ссылка на маркет', group: 'profile', secret: false,
    placeholder: 'https://market.example/item/…',
  },
  {
    key: 'accountLink', format: 'account_link', label: 'Ссылка на аккаунт', group: 'profile', secret: false,
    placeholder: 'https://steamcommunity.com/profiles/…',
  },
  {
    key: 'accountLinks', format: 'account_links', label: 'Доп. ссылки аккаунта', group: 'profile', secret: false,
    placeholder: 'Ссылки через запятую',
  },
  {
    key: 'accountId', format: 'account_id', label: 'SteamID / Account ID', group: 'profile', secret: false,
    placeholder: '76561198… или [U:1:…]',
  },
  {
    key: 'accountUsername', format: 'account_username', label: 'Ник в Steam', group: 'profile', secret: false,
    placeholder: 'Отображаемое имя (Persona Name)',
  },
  {
    key: 'tempEmail', format: 'temp_email', label: 'Временная почта', group: 'email', secret: false,
    placeholder: 'temp@example.com',
  },
  {
    key: 'tempEmailPassword', format: 'temp_email_password', label: 'Пароль временной почты', group: 'email', secret: true,
    placeholder: 'Пароль от временной почты',
  },
  {
    key: 'sharedSecret', format: 'shared_secret', label: 'Shared Secret', group: 'guard', secret: true,
    placeholder: 'Base64 из maFile',
  },
  {
    key: 'mfaFile', format: 'mfa_file', label: 'MFA File', group: 'guard', secret: false,
    placeholder: 'Путь или имя .maFile',
  },
  {
    key: 'twoFa', format: '2fa', label: '2FA', group: 'guard', secret: true,
    placeholder: 'Данные или заметка по 2FA',
  },
];

const FIELD_KEYS = FIELD_DEFS.map((field) => field.key);
const FIELD_BY_KEY = Object.fromEntries(FIELD_DEFS.map((field) => [field.key, field]));

const ACCOUNT_STRING_KEYS = [
  ...FIELD_KEYS,
  'note',
];

module.exports = {
  FIELD_DEFS,
  FIELD_GROUPS,
  FIELD_KEYS,
  FIELD_BY_KEY,
  ACCOUNT_STRING_KEYS,
};
