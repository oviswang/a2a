/** What may not stand in a table or long text, and what has to be told before it is kept. All names, numbers and passwords are made up. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkTable, checkText, contactsIn, contactsInText, namesPassword } from '#domain/assets/table-checks.ts'
import { readTable, writeTable } from '#domain/assets/table.ts'

const table = (csv: string) => { const t = readTable(csv); assert.ok('head' in t, csv); return t }
const wide = (row: string) => `项目,说明,内容,备注,更多,其他\n${row}${','.repeat(6 - row.split(',').length)}`
const rules = (csv: string) => { const t = table(csv); return checkTable(t, writeTable(t)) }

test('a password in the cell beside its name, or under its heading, is found, and named by row and column only', () => {
  for (const row of ['Wi-Fi 密码,Mugo2027!', '报警密码,4711', '后台登录,admin / Mugo2027!', 'Door code,4711#', 'Alarm PIN,90210', 'mot de passe wifi,Soleil77', 'Kata sandi WiFi,kopi2027', 'Mật khẩu Wi-Fi,phobo88', 'WLAN-Passwort,Sonne2027', '門鎖碼,8842', '비밀번호,haru2027', 'รหัสผ่าน,malee99', 'Giriş kodu,4455', 'كلمة المرور,Nour2027', 'Wi-Fi password,sunshine'])
    assert.deepEqual(rules(`项目,内容\n${row}`), [{ rule: 'credential_assignment', row: 1, column: 2 }], row)
  assert.deepEqual(rules('系统,账号,密码\n订货,mei,Harbor77\n考勤,,'), [{ rule: 'credential_assignment', row: 1, column: 3 }]); assert.deepEqual(rules('店,Passcode\n东,4711').length, 1)
  assert.deepEqual(rules('项目,,内容\n密码,,Mugo2027!'), [{ rule: 'credential_assignment', row: 1, column: 3 }], 'an empty cell in between'); assert.equal(rules('Wi-Fi 密码,Mugo2027!\n茶,1')[0]!.row, 0, 'a table without headings')
  assert.ok(!JSON.stringify(rules('项目,内容\nWi-Fi 密码,Mugo2027!')).includes('Mugo'))
})
test('a remark beside the name of a password, and names that only the checks of single texts know, hide none', () => {
  for (const row of ['报警密码（店长保管）,Mugo2027!', 'Wi-Fi password (changed monthly),Mugo2027!', '保险柜密码（勿修改）,884213', 'Wi-Fi 密码（每季度更换）,Mugo2027!', 'Alarm code (reset),4711', '保险柜（密码）,884213', 'Wi-Fi password changed,Mugo2027!', '密码 2027-01 修改,harbor77', 'API token,Mugo2027xYz', 'client_secret,Harbor77Qk', 'Secret,Mugo2027xY', 'auth token (rotated),Mugo2027xYz'])
    assert.deepEqual(rules(`项目,内容\n${row}`), [{ rule: 'credential_assignment', row: 1, column: 2 }], row)
  assert.deepEqual(rules('系统,密码（勿修改）\n订货,Harbor77!'), [{ rule: 'credential_assignment', row: 1, column: 2 }]); assert.equal(rules('Service,API token,client_secret\nShop,Mugo2027xYz,Harbor77Qk').length, 2)
  assert.deepEqual(checkText('# 开店\n\n报警密码（店长保管）：Mugo2027!\n').map((f) => f.row), [3])
})
test('what is only about a password, a login or a code is ordinary', () => {
  for (const row of ['密码规则,至少八位', '密码长度,12 位', '重置密码,找阿峰', '登录,每天 8:30 前', '登录页面,https://example.com/in', '后台登录,见手册第 3 页', 'Password policy,at least 12 characters', 'Password,ask the shop manager', '密码,问店长', 'Product code,AB-1207', 'Postal code,048583', 'Login,admin', '押金,300', 'Pinot,4711', 'Never tell anybody your password,friendly reminder', '密码修改日期,2027-01-02', '重置密码,+6561234567', 'Forgot your password,reception', 'Password policy,ISO27001', '密码更换,填 HR-2027 表', 'Secret,recipe', 'API tokens,500 per month', '登录方式,扫码 A3-2027', '密码锁,128', '密码箱,A-1207'])
    assert.deepEqual(rules(`项目,内容\n${row}`), [], row)
  assert.deepEqual(rules('系统,是否有密码\n订货,是'), [])
  for (const h of ['System,Password,Remarks', '系统,密码,user_name', 'Service,API token,client_secret']) assert.deepEqual(rules(`${h}\nShop,,`), [], h)
  // The pins of a plug, by which its rows are named. Beside a name it is somebody's.
  for (const t of ['Pin,Signal\n101,GND\n102,VCC', 'PIN No.,Signal\n1204,GND']) assert.deepEqual(rules(t), [], t)
  assert.deepEqual(rules('Staff,PIN\nMei,4711'), [{ rule: 'credential_assignment', row: 1, column: 2 }])
})
test('a heading for what belongs to one person is refused in each of the twenty languages, unless nothing stands under it', () => {
  const heads: Record<string, string[]> = {
    password: [], id_number: ['身份证号', 'Passport No.', 'Número de DNI', 'DNI', 'Numéro de passeport', 'CPF', 'Ausweisnummer', 'Codice fiscale', 'PESEL', 'TC Kimlik No', 'Номер паспорта', 'رقم الهوية', 'شناختی کارڈ نمبر', 'आधार नंबर', 'জাতীয় পরিচয়পত্র নম্বর', 'マイナンバー', '주민등록번호', 'Nomor KTP', 'No. Kad Pengenalan', 'Số CCCD', 'เลขบัตรประชาชน', 'NRIC'],
    bank_account: ['银行账号', 'Bank account no.', 'Cuenta bancaria', 'Compte bancaire', 'Conta bancária', 'Bankkonto', 'Conto bancario', 'Numer konta', 'Hesap No', 'Банковский счёт', 'الحساب البنكي', 'بینک اکاؤنٹ نمبر', 'बैंक खाता संख्या', 'ব্যাংক হিসাব নম্বর', '口座番号', '계좌번호', 'No. Rekening', 'Nombor Akaun Bank', 'Số tài khoản', 'เลขที่บัญชี', 'IBAN'],
    pay: ['月薪（元）', 'Salary (SGD)', 'Sueldo', 'Salaire brut', 'Salário', 'Bruttogehalt', 'Gehalt', 'Monatsgehalt', '实发工资', '시급', 'Stipendio', 'Wynagrodzenie', 'Maaş', 'Зарплата', 'الراتب', 'تنخواہ', 'वेतन', 'বেতন', '給与', '월급', 'Gaji pokok', 'Gaji', 'Lương', 'เงินเดือน', 'Pay'],
    home_address: ['家庭住址', 'Home address', 'Domicilio particular', 'Adresse personnelle', 'Endereço residencial', 'Privatadresse', 'Indirizzo di casa', 'Adres domowy', 'Ev adresi', 'Домашний адрес', 'عنوان المنزل', 'گھر کا پتہ', 'घर का पता', 'বাড়ির ঠিকানা', '自宅住所', '집 주소', 'Alamat rumah', 'Địa chỉ nhà', 'ที่อยู่บ้าน'],
  }
  for (const [rule, all] of Object.entries(heads)) for (const h of all) for (const form of ['NFC', 'NFD'] as const) { const name = h.normalize(form); assert.deepEqual(rules(`name,"${name}"\nMei,x1`), [{ rule, row: 0, column: 2 }], h); assert.deepEqual(rules(`name,"${name}"\nMei,`), [], `${h}: a blank form`) }
  for (const h of ['Payment terms', '付款方式', '工资发放日期', 'Delivery address', '地址', 'Number', '供应商', 'Company', 'Rib eye', 'Skills', 'Masukan', 'Espinaca', 'Login date', 'Palabra clave', 'Pay at the till', '实发', '实发数量', 'Alkoholgehalt', 'Fettgehalt', 'Zuckergehalt (g)', '奖金', '奖金池', '시급도', 'Czas dostawy (dni)', 'Dni', 'Barang masuk']) assert.deepEqual(rules(`name,${h}\nMei,x12345`), [], h)
})
test('numbers of goods and marks that look like keys are ordinary, a key is not', () => {
  assert.deepEqual(rules('货号,品名\nsk-100234-black,杯子\npk-2027-blue-xl-01,碗\nsk_tea_0001_green_s,茶'), [])
  for (const key of ['sk-live-a81bc81bdeadb51bc81b', 'sk-a8F1bc8Ydeadb51Zc81', 'ghp_a81bc81bdeadb51bc81b', 'sk_test_1234567890ab']) assert.equal(rules(`a,b\nx,${key}`)[0]!.rule, 'api_token', key)
})
test('clean tables pass: prices, goods, rotas, suppliers', () => {
  for (const t of ['品名,规格,单价（元）,备注\n铜管,6×40,12.5,整箱起\n胶圈,8×40,0.8,"含税,不含运费"', 'SKU\tName\tBarcode\tPrice\nA-100\tTea\t6901234567892\t3.20\nA-101\tCup\t4006381333931\t8.00', '| 日期 | 早班 | 晚班 |\n|---|---|---|\n| 1 月 2 日 | 小满 | 阿峰 |', '供应商,电话,起订量\n甲,+65 9123 4567,10', '品名,应发数量,实发数量\n纸箱,10,9', 'Artikel;Preis\nGlas;3,50', 'Room,Code,Opens\nSmall hall,SH-204,08:30']) assert.deepEqual(rules(t), [], t)
})
test('a table with semicolons between its cells, as spreadsheets in Europe write it, is checked cell by cell', () => assert.deepEqual(rules('Artikel;Zugang\nWLAN-Passwort;Sonne2027'), [{ rule: 'credential_assignment', row: 1, column: 2 }]))
test('a long text: a password after its name, below it, or in a table inside', () => {
  for (const [body, line] of [['# 开店\n\n## Wi-Fi 密码\n\nMugo2027!\n', 5], ['# 开店\n- 报警密码：4711\n', 2], ['# 开店\n\n| 项目 | 内容 |\n|---|---|\n| 门禁码 | 8842 |\n', 5], ['Wi-Fi password is: Mugo2027!\n', 1]] as const) { const f = checkText(body); assert.deepEqual(f.map((x) => [x.rule, x.row]), [['credential_assignment', line]], body) }
  assert.deepEqual(checkText('# 手册\n\n## 密码\n\n新员工第一天自己设，至少 12 位，三个月换一次。忘了找店长。\n\n## 登录\n\n打开 https://example.com，用工号登录。\n\n## 电话\n接听时先报店名。\n'), [])
})
test('phone numbers and mail addresses are found as they are written where the members work', () => {
  for (const n of ['+65 9123 4567', '9123 4567', '012-345 6789', '0812-3456-7890', '081-234-5678', '02 123 4567', '0912 345 678', '0917 123 4567', '(415) 555-0132', '415-555-0132', '+1 415 555 0132', '138 0013 8000', '13800138000', '0755-8888 6666', '0065 9123 4567', 'mei@example.com', '小满 138-0013-8000']) assert.equal(contactsIn(table(`名,号\n甲,${n}`)), 1, n)
  assert.equal(contactsIn(table('名,电话\n甲,62881234\n乙,\n丙,6288 1235')), 2, 'a bare number under its heading')
})
test('barcodes, order numbers, days, prices and sizes are none', () => {
  for (const t of ['货,条码\n茶,6901234567892\n杯,4006381333931', 'a,b\n茶,0012345678905\n杯,0036000291452', '订单号,数\n13800138000,2', 'Order,n\n0812345678,1', '日,时\n2027-01-02,08:30-17:30\n02.01.2027 08:30,x', 'a,价\nx,1200-1500\ny,12.50', 'a,b\nx,0.25 - 0.50\ny,8000-9000', 'a,尺寸\nx,600 x 400 x 200\ny,100-200-300', 'a,b\nx,20270102\ny,1234567']) assert.equal(contactsIn(table(t)), 0, t)
  assert.equal(contactsInText('小满 138 0013 8000\n开门 08:30，2027-01-02 起\nmei@example.com\n'), 2)
})
test('a table of the largest size is checked in no time', () => { const t = table('号,品名,说明\n' + Array.from({ length: 300 }, (_, i) => `P${i},杯子 ${i},说明第 ${i} 条，整箱起订`).join('\n')), at = performance.now(); assert.deepEqual(checkTable(t, writeTable(t)), []); assert.equal(contactsIn(t), 0); assert.ok(performance.now() - at < 1500, `${performance.now() - at} ms`) })
test('a password further on in the row, or behind its name in one cell or line, is found', () => {
  for (const row of ['Wi-Fi 密码,客人用,Mugo2027!', 'Wi-Fi password,for guests,ground floor,Mugo2027!', 'WLAN-Passwort,Gäste,Sonne$2027', '门禁码,后门,ab7#kd29!']) assert.deepEqual(rules(wide(row)).map((f) => [f.rule, f.row]), [['credential_assignment', 1]], row)
  for (const cell of ['密码 Mugo2027!', '密码Mugo2027!', 'Wi-Fi 密码是 mugo2027', 'Wi-Fi password is harbor77', 'Wi-Fi password: harbor77', 'Wi-Fi password Mugo2027!', 'WLAN-Passwort sonne2027', 'mot de passe soleil2027', '报警密码 4711', 'Wi-Fi 密码 12345678', 'Alarm code 90210#', 'Kata sandi kopi2027', 'パスワードは haru2027', 'Пароль Mugo2027!', 'password (guests) Mugo2027!'])
    { assert.deepEqual(rules(`店,内容\n东店,${cell}`), [{ rule: 'credential_assignment', row: 1, column: 2 }], cell); assert.deepEqual(checkText(`# 开店\n\n${cell}\n`).map((f) => [f.rule, f.row]), [['credential_assignment', 3]], cell) }
  assert.deepEqual(checkText('客人来了，告诉他 Wi-Fi 密码 Mugo2027!，再倒茶。\n').map((f) => f.row), [1])
  assert.ok(namesPassword('Wi-Fi 密码 Mugo2027!', '给客人')); assert.ok(namesPassword('开店手册', '开门用，密码是 mugo2027')); assert.ok(namesPassword('Wi-Fi 密码', 'Mugo2027!'))
})
test('ordinary tables, handbooks and goods that only speak of passwords, codes and locks go on passing', () => {
  for (const row of ['密码锁,黑色,DL-2200,128', '指纹密码锁 KL500b,银色,12 件,899', 'Passcode door lock,brushed,KL500b,120', 'Keypad lock,DL-2200,black,89.90', 'Code lock 4-digit,brass,40 mm,12', 'PIN pad lock,A12-77b,8 pcs,35', 'Password notebook A5,blue,NB2027,4.50', '密码本 A6,粉色,MB2027x,9.9', 'Pin header 2x20,2.54 mm,PH2540g,0.35', 'Pin 1204,GND,black,1', 'Zahlenschloss,40 mm,ZS2040m,12', 'Serrure à code,noire,SC2200b,89', 'Cerradura con contraseña,negra,CC2200b,79', 'Кодовый замок,чёрный,KZ2200b,990', '保险箱 带密码,灰色,35x25x25,1', 'USB key 64GB,USB3.0,black,9.90',
    '密码规则,至少 12 位,含数字,每 90 天换', 'Password policy,12 characters,one symbol (!),every 90 days', '后台密码,问店长,手册第 3 页,2027-01-02', 'Wi-Fi password,ask reception,Floor 2,Room 201', '忘记密码,找阿峰,分机 2207,9:00-18:00', 'Wi-Fi 密码,前台卡片上,每月 1 日换,店长', 'Passwort,beim Chef fragen,Raum 12,ab 8:30', 'Mot de passe,demander à Anne,poste 2207,lundi', 'Şifre,müdüre sorun,Oda 12,09:00', 'Login,admin,https://example.com/in?x=1,mei', 'Password reset,https://example.com/reset?id=A12b,IT,2 h', 'Product code,AB-1207,blue,12', 'Passwort Office365,Anna,2 Jahre', 'Passcode iPhone15,IT desk,10 min', 'Security label,SL2027x,100 pcs,5%', 'Promo code,SPRING27,10% off,2027-03-01',
    '木火车,J014-3,68 元/件,整箱 12 件 9.5 折', 'M8x40 bolt,A2-70,DIN933,0.12', 'Shampoo 300ml,pH5.5,C&A mix,6.90', 'Cable USB-C 2m,CB200w,100W,12.90', '杯子 350ml,CUP350b,白/蓝,15', 'Filtre à eau,FE2200b,1 pièce,35'])
    assert.deepEqual(rules(wide(row)), [], row)
  for (const text of ['# 换密码\n\n每 90 天换一次密码。新密码至少 12 位，要有数字和符号，例如一句话的首字母加年份。\n\n忘了密码，打分机 2207。\n', '# Passwords\n\nChange your password every 90 days. A password needs 12 characters or more and one of !, $ or %.\n\nNever write a password on paper. Forgot your password? Call 62881234.\n', '# Passwörter\n\nDas Passwort wird alle 90 Tage geändert. Es hat mindestens 12 Zeichen.\n', '# Mot de passe\n\nChangez votre mot de passe tous les 90 jours. Ne le donnez à personne.\n', '# パスワード\n\nパスワードは 90 日ごとに変更します。12 文字以上にしてください。\n', '# Пароль\n\nМеняйте пароль каждые 90 дней. Не короче 12 символов.\n', '# 安装密码锁\n\n把密码锁 DL-2200 装在离地 1100 mm 处，用 M8x40 螺丝。默认状态下按 # 键开机。\n', '# Door lock\n\nThe password lock KL500b runs on 4 AA batteries. Hold * for 5 seconds to set a password.\n', '# 开店\n\n1. 8:30 开门，门禁码找店长要。\n2. 打开后台，密码 90 天一换。\n3. 网络密码贴在 2 号柜。\n', '# Lễ tân\n\nĐổi mật khẩu mỗi 90 ngày. Mật khẩu tối thiểu 12 ký tự.\n', '# Recepción\n\nLa contraseña se cambia cada 90 días. La contraseña es personal.\n', '# Access\n\nThe access code is changed by the owner on day 1. The password is hashed with SHA-256.\n'])
    assert.deepEqual(checkText(text), [], text)
  for (const [title, about] of [['密码锁价目表 2027', '报价时查单价'], ['Wi-Fi 安装手册', '换路由器时照着做'], ['Password policy', 'How passwords are chosen, 2027'], ['Door locks DL-2200', 'Fitting, 4 steps'], ['门锁型号对照', '密码锁和指纹锁，找配件用'], ['Passwortregeln', 'für neue Kollegen, Stand 2027']] as const) assert.equal(namesPassword(title, about), false, title)
})
test('sizes, prices and codes beside goods that have a password in their name are ordinary, and so are postal codes and bad examples', () => {
  for (const row of ['密码键盘,得力,30*40cm,12', '密码键盘,得力,HK$120', '密码门把手,得力,NT$1200', '密码行李箱,得力,35*25*50cm', '密码拉杆箱,牛津布,35*25*50cm', '密码拉杆箱,得力,ABS+PC2', '密码门锁,铁,35*25*50cm', '门禁码读卡器,海康,US$120', 'Door code reader,Hik,US$120', 'Access code panel,Hik,S$120.00', 'Password organizer,Clever Fox,US$19.99', 'PIN code stickers,Avery,A4*100', 'Pin,brass,M8*40mm', 'Passwortbuch,Papier,A5*96S', 'Teclado con contraseña,plástico,10*12cm', 'Passwords,Security basics,IT101&IT102', '密码,问阿峰,B2&B3', '密码键盘,30*40cm,45', 'Keypad code panel,12V=2A,black', 'Password notebook,US$19.99,blue'])
    assert.deepEqual(rules(wide(row)), [], row)
  for (const t of ['Store,Address\nNorth,"12 Hill Road, Mumbai, Pincode 400001"', 'Store,Address\nNorth,Mumbai Pincode 400001', 'Store,City,Pincode\nNorth,Mumbai,400001', 'Store,City,PIN code\nNorth,Mumbai,400 001', 'Field,Value\nPIN code,560034']) assert.deepEqual(rules(t), [], t)
  for (const x of ['Ship to 12 Hill Road, Mumbai. PIN code: 400001\n', 'A bad password is abcd1234.\n', 'Ein schwaches Passwort ist abcd1234.\n']) assert.deepEqual(checkText(x), [], x); assert.equal(namesPassword('Access code', 'A4*100 labels'), false)
  // What opens a door is none of these.
  for (const t of ['Store,Door PIN code\nNorth,482913', 'Store,Pincode\nNorth,4711', 'Store,PIN\nNorth,482913', 'Item,Value\nAlarm PIN code,482913', '项目,内容\n密码,12*3456']) assert.equal(rules(t).length, 1, t)
  for (const row of ['Wi-Fi 密码（客人）,前厅,Mugo2027!', 'mot de passe wifi,clients,Soleil77!', 'Mật khẩu Wi-Fi,khách,phobo88!']) assert.deepEqual(rules(wide(row)).map((f) => f.row), [1], row)
})
test('a formula is refused, and a list that only begins with its sign, or has a remark in brackets, is none', () => {
  const found = (cell: string) => checkTable({ head: ['品名', '备注'], rows: [['a', cell]] }, '').map((f) => [f.rule, f.row, f.column])
  for (const x of ['=SUM(A2:A5)', '\t=HYPERLINK("x")', '=1+WEBSERVICE(A1)', '=LOG10(A1)', '-cmd|x!A0', "=cmd|' /C calc'!A0", "@SUM(1+9)*cmd|' /C calc'!A0", '=MSEXCEL|a!B1', '+SUM(A1:A5)', '-HYPERLINK("x","y")', '@IMPORTXML(A1,"//a")', '+CONCAT("a",A1)', '+hyperlink("http://x")', '-Sum(A1:A5)', '@concat("a",A1)']) assert.deepEqual(found(x), [['formula', 1, 2]], x)
  for (const x of ['=12', '+65 6123 4567', '-5', '@小满', '- 大号 | 现货 | 新款!', '+赠品|满99!', '-红色|蓝色!', '-XL(加大)', '+USB(C)', '-PVC(A4)', '-LED(暖光)', '@LISA(店长)', '@HR(Tan)', '+PRO(升级版)', '-SALE(50%)', '=3cm(宽)', '= 80cm(W) x 60cm(H)', '+49 (0)30 123', '- spare image(s)']) assert.deepEqual(found(x), [], x)
  const long = `=${'a'.repeat(14_000)}`, at = performance.now(); found(long); found(`-${long}|`); assert.ok(performance.now() - at < 1000, `${performance.now() - at} ms`)
})

test('the longest text that may be kept is read quickly, whatever it is made of', () => {
  const n = 15_000, rows = (x: string) => ({ head: ['品名', '备注'], rows: [['a', x]] })
  for (const [name, x] of Object.entries({ letters: 'a'.repeat(n), 'one run of Chinese': '的'.repeat(n), spaces: `password ${' '.repeat(n)}#`, stars: `a${'*'.repeat(n)}b`, brackets: '（'.repeat(n), 'signs and letters': 'a@'.repeat(n / 2) })) {
    const at = performance.now(); checkTable(rows(x), ''); checkText(x); contactsIn(rows(x)); contactsInText(x)
    assert.ok(performance.now() - at < 2000, `${name}: ${Math.round(performance.now() - at)} ms`)
  }
})
