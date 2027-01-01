/** What may not stand in a table or long text, and what has to be told before it is kept. All names, numbers and passwords are made up. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkTable, checkText, contactsIn, contactsInText } from '#domain/assets/table-checks.ts'
import { readTable, writeTable } from '#domain/assets/table.ts'

const table = (csv: string) => { const t = readTable(csv); assert.ok('head' in t, csv); return t }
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
