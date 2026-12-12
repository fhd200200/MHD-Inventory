/** i18n namespace for the plugin's texts. English is the source; Arabic is added here. */
export const NS = "@mhd/plugin-inventory";

export const AR: Record<string, string> = {
  "MHD Inventory": "المخازن",
  "Inventory settings": "إعدادات المخازن",
  receive: "استلام",
  issue: "صرف",
  transfer: "تحويل",
  adjust: "تسوية",
  count: "جرد",
  "landed cost": "تكاليف وصول",
  revaluation: "إعادة تقييم",
  "Landed cost": "تكاليف الوصول",
  "Inventory revaluation": "إعادة تقييم المخزون",
  Amount: "المبلغ",
  "The quantity received: the line's charge is spread over it.":
    "الكمية المستلمة: يوزَّع عليها مبلغ البند.",
  "The line field with the line's share of the charges. Spread by quantity or value, posting writes the share here; by hand, enter it.":
    "حقل البند الذي يحمل نصيبه من الرسوم. عند التوزيع حسب الكمية أو القيمة يكتب الترحيل النصيب فيه، وعند التوزيع اليدوي يُدخَل باليد.",
  "The line field with the value added to the stock; a negative amount takes value off.":
    "حقل البند الذي يحمل القيمة المضافة إلى المخزون؛ والمبلغ السالب ينقص القيمة.",
  "Charges total": "إجمالي الرسوم",
  "The document field with the total of the charges (freight, customs duty, insurance). Needed to spread them; by hand, the lines' amounts must add up to it.":
    "حقل المستند الذي يحمل إجمالي الرسوم (الشحن والجمارك والتأمين). مطلوب لتوزيعها، وعند التوزيع اليدوي يجب أن يساويه مجموع مبالغ البنود.",
  "Distribute charges based on": "توزيع الرسوم حسب",
  "Quantity: by each line's quantity. Value: by quantity times unit cost. Manually: each line's amount as entered.":
    "الكمية: حسب كمية كل بند. القيمة: حسب الكمية في تكلفة الوحدة. يدويًا: مبلغ كل بند كما أُدخل.",
  "Distribute manually": "توزيع يدوي",
  "Chosen on the document (optional)": "يُختار في المستند (اختياري)",
  "A document field whose value (quantity, value or manual) chooses for each document instead.":
    "حقل في المستند تحدد قيمته (quantity أو value أو manual) طريقة التوزيع لكل مستند بدلًا من ذلك.",
  "The charges go to the stock received, as far as it is still on hand. The share of goods already issued is kept as the move's variance.":
    "تُضاف الرسوم إلى المخزون المستلم بقدر ما بقي منه. ونصيب ما صُرف منه يُسجَّل فرقًا على الحركة.",
  "Source line": "بند المصدر",
  "Line {{line}}: the item has no stock in this warehouse to revalue.":
    "البند {{line}}: لا يوجد رصيد للصنف في هذا المخزن لإعادة تقييمه.",
  "The lines' amounts add up to {{lines}}, not the charges total {{total}}.":
    "مجموع مبالغ البنود {{lines}}، وليس إجمالي الرسوم {{total}}.",
  "Source document": "مستند المصدر",
  Return: "المرتجع",
  "Return against": "مرتجع مقابل",
  "For a return: the line field that links each line to the line it returns, such as a return to supplier's link to the receipt line. It comes back at that line's cost, and no more than its quantity.":
    "للمرتجع: حقل البند الذي يربط كل بند بالبند الذي يرجعه، مثل ربط مرتجع المورد ببند الاستلام. يرجع بتكلفة ذلك البند، وبما لا يزيد على كميته.",
  "Line {{line}}: choose the line it returns.": "البند {{line}}: اختر البند الذي يرجعه.",
  "Line {{line}}: the line it returns is not posted, or was cancelled.":
    "البند {{line}}: البند الذي يرجعه غير مرحَّل أو أُلغي.",
  "Line {{line}}: the item is not the one of the line it returns.":
    "البند {{line}}: الصنف ليس صنف البند الذي يرجعه.",
  "Line {{line}}: at most {{left}} is left to return of that line.":
    "البند {{line}}: المتبقي للإرجاع من ذلك البند {{left}} على الأكثر.",
  "Posted returns take from this document's lines: cancel them first.":
    "توجد مرتجعات مرحَّلة على بنود هذا المستند: ألغها أولًا.",
  "Line {{line}}: no counted quantity; write 0 if none was found.":
    "البند {{line}}: لم تُكتب الكمية المعدودة؛ اكتب 0 إذا لم يوجد شيء.",
  "Get items from": "جلب البنود من",
  Source: "المصدر",
  "Get items": "جلب البنود",
  "The lines come from another document: replace them, or get these into a new document.":
    "البنود الحالية من مستند آخر: استبدلها، أو اجلب هذه البنود في مستند جديد.",
  "Warehouse stock": "رصيد المخزن",
  "Every item with stock in the document's warehouse is added, with the quantity left empty: write what you count.":
    "يُضاف كل صنف له رصيد في مخزن المستند، وتبقى الكمية فارغة: اكتب ما تعدّه.",
  "Its lines are added with what is left of each: the quantity less what posted documents took from it.":
    "تُضاف بنوده بالمتبقي من كل بند: الكمية ناقص ما أخذته المستندات المرحَّلة منه.",
  "The lines already in the document": "البنود الموجودة في المستند",
  "Keep them, and add what is not there": "أبقِها، وأضف ما ليس موجودًا",
  "Replace them": "استبدلها",
  "Nothing to get.": "لا توجد بنود لجلبها.",
  "This document has no sources of items.": "لا توجد مصادر بنود لهذا المستند.",
  "{{count}} lines in the document.": "عدد البنود في المستند: {{count}}.",
  "Warehouse stock: every item with stock in the document's warehouse, the quantity left empty to be counted. Document: the lines of another document, with what is left of each.":
    "رصيد المخزن: كل صنف له رصيد في مخزن المستند، والكمية فارغة لتُعدّ. مستند: بنود مستند آخر، بالمتبقي من كل بند.",
  "The name users see for this source, such as Purchase order.":
    "الاسم الذي يراه المستخدمون لهذا المصدر، مثل أمر الشراء.",
  "Source collection": "جدول المصدر",
  "The documents the lines come from, such as purchase orders.":
    "المستندات التي تأتي منها البنود، مثل أوامر الشراء.",
  "Its lines field": "حقل بنوده",
  "The one-to-many field that holds the source document's lines.":
    "حقل الربط (واحد إلى متعدد) الذي يحمل بنود مستند المصدر.",
  "Its quantity": "كميته",
  "The source line's quantity. The line gets what is left of it: less what posted documents of this type took from that line.":
    "كمية بند المصدر. يأخذ البند المتبقي منها: ناقص ما أخذته المستندات المرحَّلة من هذا النوع من ذلك البند.",
  "Line link": "ربط البند",
  "A many-to-one field of the line to the source's lines: it keeps where each line came from, to know what is left.":
    "حقل ربط (متعدد إلى واحد) في البند يشير إلى بنود المصدر: يحفظ مصدر كل بند لمعرفة المتبقي.",
  "Document link (optional)": "ربط المستند (اختياري)",
  "A many-to-one field of the document to the source documents: it is set to the document the items came from.":
    "حقل ربط (متعدد إلى واحد) في المستند يشير إلى مستندات المصدر: يُضبط على المستند الذي جاءت منه البنود.",
  "Condition (optional)": "الشرط (اختياري)",
  "A NocoBase filter the source document must match, e.g. an approved order.":
    "فلتر يجب أن يطابقه مستند المصدر، مثل أمر معتمد.",
  "Copied fields": "الحقول المنسوخة",
  "Line fields filled from the source line, such as the item and the unit cost from the price, or from the source document (doc.), such as its warehouse. The item is needed.":
    "حقول البند التي تُملأ من بند المصدر، مثل الصنف، وتكلفة الوحدة من السعر، أو من مستند المصدر (doc.) مثل مخزنه. الصنف مطلوب.",
  "Line field": "حقل البند",
  "Source line field": "حقل بند المصدر",
  "Add source": "إضافة مصدر",
  "Where the form's Get items from button fills the lines: the warehouse stock (for a count) or another document (a receipt from a purchase order).":
    "من أين يملأ زر «جلب البنود من» بنود النموذج: رصيد المخزن (للجرد) أو مستند آخر (استلام من أمر شراء).",
  "A NocoBase filter the document must match, e.g. an approval status.":
    "فلتر يجب أن يطابقه المستند، مثل حالة الاعتماد.",
  Action: "الحركة",
  Actions: "إجراءات",
  "Add document profile": "إضافة ملف مستند",
  "Add this block to a document's popup.": "أضف هذا البلوك إلى نافذة المستند.",
  "Add transaction type": "إضافة نوع حركة",
  Add: "إضافة",
  "After posting": "بعد الترحيل",
  "Allow negative stock": "السماح بالرصيد السالب",
  Attributes: "بيانات الحركة",
  "Average cost": "متوسط التكلفة",
  "Base units in one unit of the line, e.g. 1000 for t to kg.":
    "عدد الوحدات الأساسية في وحدة البند، مثلًا 1000 من الطن إلى الكيلوجرام.",
  "Cancel date": "تاريخ الإلغاء",
  "Cancel posting": "إلغاء الترحيل",
  "Cancelled value": "قيمة حالة الإلغاء",
  "Cancelling writes reversing stock moves at the original cost. The document stays, marked cancelled, and cannot be posted again.":
    "يُنشئ الإلغاء حركات عكسية بالتكلفة الأصلية نفسها. يبقى المستند بحالة ملغى، ولا يمكن ترحيله مرة أخرى.",
  "Capitals, digits, - or _": "حروف كبيرة وأرقام و - أو _",
  Close: "إغلاق",
  Code: "الرمز",
  "Condition for posting (optional)": "شرط الترحيل (اختياري)",
  Date: "التاريخ",
  "Delete this profile?": "حذف ملف المستند هذا؟",
  Delete: "حذف",
  Dimensions: "أبعاد المخزون",
  "Document collection": "جدول المستند",
  "Document date field": "حقل تاريخ المستند",
  "Document profiles": "ملفات المستندات",
  Document: "المستند",
  "Draft value": "قيمة حالة المسودة",
  "Edit document profile": "تعديل ملف المستند",
  "Edit transaction type": "تعديل نوع الحركة",
  Edit: "تعديل",
  "Empty: the day of posting.": "إذا تُرك فارغًا: يوم الترحيل.",
  Enabled: "مفعّل",
  "Feeds cost control": "يغذّي التكاليف",
  Field: "الحقل",
  "For item names in stock lists.": "لأسماء الأصناف في قوائم المخزون.",
  "Inventory works only with the main data source.": "تعمل المخازن مع مصدر البيانات الرئيسي فقط.",
  "Item {{item}} has moves dated {{lastPostingDate}} in this warehouse; post on or after that date.":
    "للصنف {{item}} حركات بتاريخ {{lastPostingDate}} في هذا المخزن؛ رحّل في هذا التاريخ أو بعده.",
  Item: "الصنف",
  "Items collection": "جدول الأصناف",
  "Stock collections": "جداول المخزون",
  "Stock balances (an item in a warehouse) and Item stock (an item in all warehouses) are read-only collections of the stock ledger's balances. Use them like any collection: in tables, charts, filters and workflows. Who sees them is set in the roles' collection permissions.":
    "أرصدة المخزون (صنف في مخزن) ومخزون الصنف (صنف في كل المخازن) جدولان للقراءة فقط من أرصدة دفتر المخزون. استخدمهما مثل أي جدول: في الجداول والرسوم البيانية والفلاتر وسير العمل. ويُحدَّد من يراهما في صلاحيات الجداول للأدوار.",
  "Add stock fields to items and warehouses": "إضافة حقول المخزون إلى الأصناف والمخازن",
  "Adds Stock (balances per warehouse) and On hand (the total) to the items, and Stock to the warehouses, so their pages can show them.":
    "يضيف حقل المخزون (الرصيد في كل مخزن) والرصيد المتاح (الإجمالي) إلى الأصناف، وحقل المخزون إلى المخازن، لتعرضها صفحاتها.",
  Added: "أُضيف",
  "Already there": "موجود من قبل",
  "Not added, another field has this name": "لم يُضف، يوجد حقل آخر بهذا الاسم",
  "For item names in stock lists, and the Item link of the stock collections.":
    "لأسماء الأصناف في قوائم المخزون، ولربط جداول المخزون بالصنف.",
  "For warehouse names in stock lists, and the Warehouse link of the stock collections.":
    "لأسماء المخازن في قوائم المخزون، ولربط جداول المخزون بالمخزن.",
  "Last move": "آخر حركة",
  Line: "البند",
  "Lines field": "حقل البنود",
  Lines: "البنود",
  "Name, e.g. project": "الاسم، مثلًا project",
  "Negative stock": "الرصيد السالب",
  "No document profiles yet.": "لا توجد ملفات مستندات بعد.",
  "No record": "لا يوجد سجل",
  "No stock yet.": "لا يوجد مخزون بعد.",
  "No warehouse allows negative stock.": "لا يوجد مخزن يسمح بالرصيد السالب.",
  No: "لا",
  "Not enough stock of item {{item}} in warehouse {{warehouse}}: {{available}} available, {{needed}} needed.":
    "رصيد الصنف {{item}} في المخزن {{warehouse}} غير كافٍ: المتاح {{available}} والمطلوب {{needed}}.",
  "Not posted yet.": "لم يُرحَّل بعد.",
  "Post to stock": "ترحيل للمخزون",
  Post: "ترحيل",
  "Posted documents stay posted and read-only; new ones cannot be posted.":
    "تبقى المستندات المرحّلة مرحّلة وللقراءة فقط، ولا يمكن ترحيل مستندات جديدة.",
  "Posted value": "قيمة حالة الترحيل",
  "Posted.": "تم الترحيل.",
  "Posting cancelled.": "تم إلغاء الترحيل.",
  "Posting date field": "حقل تاريخ الترحيل",
  "Posting date": "تاريخ الترحيل",
  "Postings dated on or before this day are refused.": "يُرفض أي ترحيل بتاريخ هذا اليوم أو قبله.",
  Quantity: "الكمية",
  Reason: "السبب",
  "Receipts need it; adjustments and counts use it when given. A landed cost spread by value uses it.":
    "مطلوب في الاستلام، وتستخدمه التسوية والجرد إذا أُدخل، وتستخدمه تكاليف الوصول الموزعة حسب القيمة.",
  "Receiving warehouse": "المخزن المستلم",
  Remove: "إزالة",
  Required: "مطلوب",
  Reversal: "عكس",
  Save: "حفظ",
  "Saved.": "تم الحفظ.",
  "Deleted.": "تم الحذف.",
  "Show empty balances": "إظهار الأرصدة الصفرية",
  "Status field": "حقل الحالة",
  "Stock after": "الرصيد بعد",
  "Stock balances": "أرصدة المخزون",
  "Stock dimensions": "أبعاد المخزون",
  "Stock moves of this document": "حركات المخزون لهذا المستند",
  "Stock period closed through": "فترة المخزون مقفلة حتى",
  "Item {{item}} in warehouse {{warehouse}}: a quantity or amount is too large to store.":
    "الصنف {{item}} في المخزن {{warehouse}}: إحدى الكميات أو المبالغ أكبر من الحد الذي يمكن حفظه.",
  "Line {{line}}: the item has no average cost in this warehouse; give the unit cost of what was found.":
    "السطر {{line}}: ليس للصنف متوسط تكلفة في هذا المخزن؛ أدخل تكلفة الوحدة للكمية الموجودة.",
  "On the books: {{book}}. Found: {{difference}} against it.":
    "الرصيد الدفتري: {{book}}. الفرق في الجرد: {{difference}}.",
  "Clear the collection?": "هل تريد إفراغ المجموعة؟",
  "Stock has moves. Without the items or warehouses collection, stock pages and reports show keys in place of names, and the stock collections lose their Item and Warehouse links.":
    "في المخزون حركات. من غير مجموعة الأصناف أو المخازن تعرض صفحات المخزون وتقاريره المفاتيح بدل الأسماء، وتفقد مجموعات المخزون روابط الصنف والمخزن.",
  Clear: "إفراغ",
  Cancel: "إلغاء",
  "Stock settings": "إعدادات المخزون",
  "Stored on each move, such as the project or cost code an issue is charged to.":
    "تُسجَّل على كل حركة، مثل المشروع أو بند التكلفة الذي يُحمَّل عليه الصرف.",
  'The condition must be a JSON filter, e.g. {"approval_status": "approved"}.':
    'يجب أن يكون الشرط فلتر JSON، مثلًا {"approval_status": "approved"}.',
  "The document does not exist or is outside your access.": "المستند غير موجود أو خارج صلاحياتك.",
  "The document does not meet the condition for posting (for example, it is not approved yet).":
    "المستند لا يستوفي شرط الترحيل (مثلًا لم يُعتمد بعد).",
  "The document's status does not allow this action. Refresh the page.":
    "حالة المستند لا تسمح بهذا الإجراء. حدّث الصفحة.",
  "The stock period is closed through {{lockedThrough}}.":
    "فترة المخزون مقفلة حتى {{lockedThrough}}.",
  "They split the stock balance, such as project stock.": "تقسّم رصيد المخزون، مثل مخزون المشروع.",
  "This collection is not set up for inventory posting.": "هذا الجدول غير مُعدّ لترحيل المخزون.",
  "This document is posted (or cancelled) and cannot be changed. Cancel it to reverse its stock moves.":
    "هذا المستند مرحّل (أو ملغى) ولا يمكن تعديله. ألغِ ترحيله لعكس حركاته.",
  Title: "العنوان",
  "Documents of this collection are posted: the lines field, status field and posted and cancelled values cannot change.":
    "توجد مستندات مرحّلة من هذا الجدول: لا يمكن تغيير حقل البنود وحقل الحالة وقيمتي المرحّل والملغى.",
  "The document or the stock changed since the preview. Check the new values and post again.":
    "تغيّر المستند أو المخزون بعد المعاينة. راجع القيم الجديدة ثم رحّل مرة أخرى.",
  "Documents of this collection are already posted. Disable the profile instead of deleting it.":
    "توجد مستندات مرحّلة من هذا الجدول. عطّل الملف بدلًا من حذفه.",
  "Total value": "إجمالي القيمة",
  "Transaction type": "نوع الحركة",
  "Transaction types": "أنواع الحركات",
  Type: "النوع",
  "Unit cost": "تكلفة الوحدة",
  "Conversion factor": "معامل التحويل",
  Value: "القيمة",
  "Warehouse (key)": "المخزن (المفتاح)",
  "Warehouse key": "مفتاح المخزن",
  Warehouse: "المخزن",
  "Warehouses collection": "جدول المخازن",
  "Write the unit cost to": "اكتب تكلفة الوحدة في",
  "Write the value to": "اكتب القيمة في",
  "Write the document total to": "اكتب إجمالي المستند في",
  Yes: "نعم",
  "You do not have permission to do this.": "ليس لديك صلاحية لتنفيذ هذا الإجراء.",
  "Inventory event": "حدث مخزني",
  "Runs when a document is posted or its posting is cancelled, with the stock moves and their cost.":
    "يعمل عند ترحيل مستند أو إلغاء ترحيله، مع حركات المخزون وتكلفتها.",
  "Synchronous: the workflow runs inside the posting; if it fails, nothing is posted. Use it for cost entries. Asynchronous: it runs after the posting is saved.":
    "متزامن: يعمل الـ workflow ضمن الترحيل، وإذا فشل لا يُرحَّل شيء. استخدمه لقيود التكلفة. غير متزامن: يعمل بعد حفظ الترحيل.",
  "Trigger on": "يعمل عند",
  "Choose at least one event.": "اختر حدثًا واحدًا على الأقل.",
  "Document posted": "ترحيل مستند",
  "Posting cancelled": "إلغاء ترحيل",
  Documents: "المستندات",
  "Leave empty for all documents.": "اتركه فارغًا لكل المستندات.",
  "Leave empty for all types.": "اتركه فارغًا لكل الأنواع.",
  "Only transaction types that affect cost": "أنواع الحركات التي تؤثر على التكلفة فقط",
  "Inventory: Post document": "المخزون: ترحيل مستند",
  "Posts a document, or cancels its posting, as a given user. In a synchronous workflow it is part of the same transaction.":
    "يرحّل مستندًا أو يلغي ترحيله باسم مستخدم محدد. في الـ workflow المتزامن يكون جزءًا من العملية نفسها.",
  "Document ID": "رقم المستند",
  "Act as user": "باسم المستخدم",
  "The node posts as this user, and only if their roles allow it. Usually the user who started the workflow.":
    "تُرحّل العقدة باسم هذا المستخدم، وفقط إذا سمحت أدواره بذلك. غالبًا المستخدم الذي شغّل الـ workflow.",
  "User ID": "رقم المستخدم",
  "Leave empty for the document's date (cancel: today).":
    "اتركه فارغًا لتاريخ المستند (الإلغاء: اليوم).",
  "Cancel reason": "سبب الإلغاء",
  "Event (post or cancel)": "الحدث (ترحيل أو إلغاء)",
  "Posting ID": "رقم الترحيل",
  "Cancelled posting ID": "رقم الترحيل الملغي",
  "Affects cost": "يؤثر على التكلفة",
  "Document date": "تاريخ المستند",
  Moves: "الحركات",
  "Move ID": "رقم الحركة",
  "Line ID": "رقم البند",
  Variance: "الفرق",
  'The workflow "{{title}}" failed, so nothing was posted.':
    'فشل الـ workflow "{{title}}"، فلم يُرحَّل شيء.',
  "Stock consistency check": "مراجعة تطابق المخزون",
  "Consistency check": "مراجعة التطابق",
  "As of": "حتى تاريخ",
  "Show matching rows": "عرض المطابق أيضًا",
  Refresh: "تحديث",
  "Export to Excel": "تصدير إلى Excel",
  "Stock against its moves": "المخزون مقابل حركاته",
  "Stock against cost": "المخزون مقابل التكاليف",
  "For each item and warehouse, the moves must add up to the balance, and to the running balance on the last move.":
    "لكل صنف ومخزن، يجب أن يساوي مجموع الحركات الرصيد، ويساوي الرصيد المسجل على آخر حركة.",
  "For each stock document, the value of its moves must equal the total of its cost entries.":
    "لكل مستند مخزون، يجب أن تساوي قيمة حركاته مجموع قيوده في التكاليف.",
  "{{checked}} {{what}} checked: everything matches.":
    "تمت مراجعة {{checked}} {{what}}: كل شيء مطابق.",
  "{{checked}} {{what}} checked: {{differences}} with a difference.":
    "تمت مراجعة {{checked}} {{what}}: يوجد فرق في {{differences}}.",
  balances: "رصيد",
  documents: "مستند",
  "Only the first 2,000 rows are listed.": "تُعرض أول 2,000 سطر فقط.",
  "The cost check is not set up. An administrator sets where the cost entries are in Inventory settings, Cost entries.":
    "مقارنة التكاليف غير مُعدّة. يحدد المسؤول مكان قيود التكاليف من إعدادات المخازن، قيود التكاليف.",
  "You cannot read the cost entries, so the cost check is not shown.":
    "ليس لديك صلاحية عرض قيود التكاليف، لذلك لا تظهر مقارنة التكاليف.",
  "Only the cost entries you can see are counted, so a difference may be an entry outside your access.":
    "تُحسب قيود التكاليف التي يمكنك رؤيتها فقط، لذا قد يكون الفرق قيدًا خارج صلاحياتك.",
  "Quantity from moves": "الكمية من الحركات",
  "Quantity on last move": "الكمية على آخر حركة",
  "Balance quantity": "كمية الرصيد",
  "Value from moves": "القيمة من الحركات",
  "Value on last move": "القيمة على آخر حركة",
  "Balance value": "قيمة الرصيد",
  Result: "النتيجة",
  Matches: "مطابق",
  Differs: "مختلف",
  "Not posted": "غير مرحّل",
  Available: "المتاح",
  "Available stock": "الرصيد المتاح",
  "This line needs {{needed}}; {{available}} available.":
    "يحتاج هذا البند {{needed}}، والمتاح {{available}}.",
  Difference: "الفرق",
  "Document key": "رقم المستند",
  "Stock value": "قيمة المخزون",
  "Cost value": "قيمة التكاليف",
  "Cost entries": "قيود التكاليف",
  "Cost collection": "جدول التكاليف",
  "Field with the document's collection": "الحقل الذي يحتوي جدول المستند",
  "Holds the name of the stock document's collection, such as issues.":
    "يحتوي اسم جدول مستند المخزون، مثل أذون الصرف.",
  "Field with the document": "الحقل الذي يحتوي المستند",
  "Holds the key of the stock document.": "يحتوي رقم مستند المخزون.",
  "Amount field": "حقل المبلغ",
  "Date field": "حقل التاريخ",
  "For the report's date. Without one, every entry counts.":
    "لتاريخ التقرير. بدونه تُحسب كل القيود.",
  "Only entries matching (optional)": "القيود المطابقة فقط (اختياري)",
  'A JSON filter, e.g. {"entry_type": "actual"}.': 'فلتر JSON، مثلًا {"entry_type": "actual"}.',
  'The filter must be a JSON filter, e.g. {"entry_type": "actual"}.':
    'يجب أن يكون الفلتر بصيغة JSON، مثلًا {"entry_type": "actual"}.',
  "Choose where the cost entries of stock documents are. The consistency check compares each document with its entries; with Post cost automatically on, posting a document writes them too.":
    "حدد مكان قيود التكاليف لمستندات المخزون. تقارن مراجعة التطابق كل مستند بقيوده، وعند تفعيل ترحيل التكاليف تلقائيًا يكتبها الترحيل أيضًا.",
  "Post cost automatically": "ترحيل التكاليف تلقائيًا",
  "Posting a document writes one cost entry per stock move, in the same transaction: if an entry cannot be written, nothing is posted. Cancelling writes the reversing entries. Turn off the cost workflows that wrote these entries before.":
    "يكتب ترحيل المستند قيد تكاليف لكل حركة مخزون في العملية نفسها: إذا تعذرت كتابة قيد لا يُرحَّل شيء. ويكتب الإلغاء القيود العكسية. أوقف workflows التكاليف التي كانت تكتب هذه القيود من قبل.",
  "Stock move field": "حقل حركة المخزون",
  "Holds the stock move each entry is for, so a move never gets a second entry. Make it unique in the collection.":
    "يحتوي حركة المخزون التي يخصها كل قيد، حتى لا تُسجَّل للحركة قيدان. اجعله فريدًا في الجدول.",
  "Reversal field": "حقل القيد العكسي",
  "A yes/no field set to yes on the entries a cancel writes.":
    "حقل نعم/لا يُضبط على نعم في القيود التي يكتبها الإلغاء.",
  "Other fields of each entry": "حقول القيد الأخرى",
  "The document, amount, date and stock move are filled in already. A line attribute is set in the document profile (such as project or cost code); a fixed value of a link field is the linked record's ID.":
    "المستند والمبلغ والتاريخ وحركة المخزون تُملأ تلقائيًا. خصائص البند تُحدد في ملف إعداد المستند (مثل المشروع أو بند التكلفة)، والقيمة الثابتة لحقل الربط هي رقم السجل المرتبط.",
  "Add field": "إضافة حقل",
  "Line attribute": "خاصية البند",
  "Document field": "حقل في المستند",
  "Fixed value": "قيمة ثابتة",
  "Transaction types with cost entries": "أنواع الحركات التي لها قيود تكاليف",
  "An issue lowers the stock value and is a positive cost: choose Opposite sign. Types without cost entries are not compared or posted.":
    'الصرف يُنقص قيمة المخزون ويُسجَّل تكلفةً موجبة: اختر "إشارة عكسية". الأنواع التي ليس لها قيود تكاليف لا تُقارن ولا تُرحَّل.',
  "In cost": "في التكاليف",
  "No cost entries": "بلا قيود تكاليف",
  "Turn off the cost check and cost posting?": "إيقاف مقارنة التكاليف وترحيلها؟",
  "Cost entries were already written for these stock moves, so nothing was posted.":
    "قيود التكاليف لهذه الحركات مكتوبة من قبل، لذلك لم يُرحَّل شيء.",
  "The cost entry could not be written, so nothing was posted: {{reason}}":
    "تعذرت كتابة قيد التكاليف، لذلك لم يُرحَّل شيء: {{reason}}",
  "Opposite sign": "إشارة عكسية",
  "Same sign": "نفس الإشارة",
  "Turn off": "إيقاف",
  "Opening balance": "رصيد افتتاحي",
  "Stock from before the system: only as the first move of an item in a warehouse, with a unit cost above zero.":
    "مخزون سابق لبدء النظام: يُسجَّل فقط كأول حركة للصنف في المخزن، وبتكلفة وحدة أكبر من صفر.",
  "Line {{line}}: the item already has stock moves in this warehouse. An opening balance must be its first move.":
    "البند {{line}}: للصنف حركات سابقة في هذا المخزن. يجب أن يكون الرصيد الافتتاحي أول حركة له.",
  "Line {{line}}: an opening balance needs a unit cost above zero.":
    "البند {{line}}: يحتاج الرصيد الافتتاحي إلى تكلفة وحدة أكبر من صفر.",
  // Stock ledger and default pages.
  "Stock ledger": "دفتر حركة المخزون",
  From: "من",
  To: "إلى",
  In: "وارد",
  Out: "منصرف",
  "Value after": "القيمة بعد",
  "No moves.": "لا توجد حركات.",
  Inventory: "المخزون",
  Pages: "الصفحات",
  Made: "تم إنشاؤها",
  "Not made": "لم تُنشأ بعد",
  "Create inventory pages": "إنشاء صفحات المخزون",
  "Pages made: {{count}}. Reload the page to see them in the menu.":
    "تم إنشاء {{count}} صفحة. حدّث الصفحة لتظهر في القائمة.",
  "Every page is there already.": "كل الصفحات موجودة بالفعل.",
  "Document pages": "صفحات المستندات",
  "A page for each document type: its list with Post and Cancel, a form with its lines and the stock available, and a view with its stock moves. The status is set by posting and cancelling, and a posted document cannot be edited or deleted.":
    "صفحة لكل نوع مستند: قائمة المستندات بأزرار الترحيل والإلغاء، ونموذج يحتوي البنود والكمية المتاحة، وشاشة عرض بحركات المخزون. تتغير الحالة بالترحيل والإلغاء فقط، ولا يمكن تعديل المستند المرحّل أو حذفه.",
  "Set up a document profile first, on the Document profiles tab.":
    "أعدّ ملف مستند أولًا من تبويب ملفات المستندات.",
  "Make page": "إنشاء الصفحة",
  "Page made. Reload the page to see it in the menu.":
    "تم إنشاء الصفحة. حدّث الصفحة لتظهر في القائمة.",
  "Another administrator is making the inventory pages. Try again in a minute.":
    "يقوم مسؤول آخر بإنشاء صفحات المخزون الآن. حاول مرة أخرى بعد دقيقة.",
  "Makes an Inventory menu with ready pages. They are ordinary pages: change them in the UI editor as you like. Pages already made are left as they are; a deleted one is made again.":
    'ينشئ قائمة "المخزون" بصفحات جاهزة. هي صفحات عادية يمكنك تعديلها بمحرر الواجهة كما تريد. الصفحات المُنشأة سابقًا تبقى كما هي، والمحذوفة يُعاد إنشاؤها.',
  "Table column settings": "إعدادات عمود الجدول",
  "Column title": "عنوان العمود",
  "Column width": "عرض العمود",
  // Help tips on fields and block controls.
  "Exchange rate": "سعر الصرف",
  "When the unit cost is in the document's currency: the field with base currency per unit of it, such as doc.fx_rate. The unit cost is multiplied by it.":
    "إذا كانت تكلفة الوحدة بعملة المستند: الحقل الذي فيه قيمة الوحدة من تلك العملة بالعملة الأساسية، مثل doc.fx_rate. تُضرب تكلفة الوحدة فيه.",
  "Line condition (optional)": "شرط البند (اختياري)",
  "Only lines whose field has one of the values move stock, such as stock mode = stocked. The other lines are left out.":
    "لا تُحرّك المخزون إلا البنود التي يحمل حقلها إحدى القيم، مثل طريقة التخزين = stocked. أما البنود الأخرى فتُترك.",
  Values: "القيم",
  "The values of the field that make a line move stock.": "قيم الحقل التي تجعل البند يُحرّك المخزون.",
  "The collection of the documents to post, such as goods receipts.":
    "جدول المستندات التي تُرحَّل، مثل أذون الاستلام.",
  "The name users see for this document type.":
    "الاسم الذي يراه المستخدمون لهذا النوع من المستندات.",
  "What posting does to the stock (receive, issue, transfer, adjust, count, landed cost or revaluation) and the code on each stock move.":
    "ما يفعله الترحيل بالمخزون (استلام أو صرف أو تحويل أو تسوية أو جرد أو تكاليف وصول أو إعادة تقييم)، والرمز المسجل على كل حركة مخزون.",
  "When off, new documents cannot be posted; posted ones stay as they are.":
    "عند الإيقاف لا يمكن ترحيل مستندات جديدة، وتبقى المستندات المرحّلة كما هي.",
  "The one-to-many field that holds the document's lines.":
    "حقل العلاقة (واحد إلى متعدد) الذي يحتوي بنود المستند.",
  "The field that holds the document's status. Only posting and cancelling change it.":
    "الحقل الذي يحتوي حالة المستند. يغيّره الترحيل والإلغاء فقط.",
  "The status of a document not posted yet. A new document starts with it.":
    "حالة المستند الذي لم يُرحَّل بعد. يبدأ بها المستند الجديد.",
  "The status posting sets. A posted document cannot be edited or deleted.":
    "الحالة التي يضعها الترحيل. لا يمكن تعديل المستند المرحّل أو حذفه.",
  "The status cancelling sets. A cancelled document cannot be posted again.":
    "الحالة التي يضعها إلغاء الترحيل. لا يمكن ترحيل المستند الملغى مرة أخرى.",
  "The document's own date, shown with its moves in the stock ledger.":
    "تاريخ المستند نفسه، ويظهر مع حركاته في دفتر حركة المخزون.",
  "The line field with the item (a many-to-one field to the items).":
    "حقل البند الذي يحتوي الصنف (علاقة بجدول الأصناف).",
  "The warehouse of each line: a field of the line, or of the document such as doc.warehouse.":
    "مخزن كل بند: حقل في البند، أو حقل في المستند مثل doc.warehouse.",
  "For a transfer: the warehouse the stock moves into.":
    "في التحويل: المخزن الذي ينتقل إليه المخزون.",
  "The line field with the quantity, in the line's unit.":
    "حقل البند الذي يحتوي الكمية بوحدة البند.",
  "After posting, the unit cost the posting used is written to this line field.":
    "بعد الترحيل تُكتب تكلفة الوحدة التي استخدمها الترحيل في حقل البند هذا.",
  "After posting, the line's stock value (quantity times unit cost) is written to this line field.":
    "بعد الترحيل تُكتب قيمة البند في المخزون (الكمية مضروبة في تكلفة الوحدة) في حقل البند هذا.",
  "After posting, the total stock value of the document's moves is written to this document field. Cancelling leaves it as it is: the reversal is in the stock ledger.":
    "بعد الترحيل، يُكتب إجمالي قيمة حركات المستند المخزنية في هذا الحقل من المستند. ولا يغيّره الإلغاء، لأن العكس يُسجَّل في دفتر المخزون.",
  "A short unique code, such as RCV-MAT, kept on each stock move. It cannot change later.":
    "رمز قصير فريد، مثل RCV-MAT، يُسجَّل على كل حركة مخزون. لا يمكن تغييره لاحقًا.",
  "The name users see for this transaction type.": "الاسم الذي يراه المستخدمون لنوع الحركة هذا.",
  "Receive adds stock, issue takes it out, transfer moves it between warehouses, adjust corrects it up or down, count sets it to the quantity found and posts the difference.":
    "الاستلام يضيف للمخزون، والصرف يُخرج منه، والتحويل ينقله بين المخازن، والتسوية تصحّحه بالزيادة أو النقص، والجرد يجعله مساويًا للكمية الموجودة فعلًا ويرحّل الفرق.",
  "Its postings count as cost: workflows on the Inventory event can take only these, and the consistency check compares them with the cost entries.":
    "تُعد ترحيلاته تكلفة: يمكن لـ workflow حدث المخزون أن يأخذها وحدها، وتقارنها مراجعة التطابق بقيود التكاليف.",
  "When off, documents of this type cannot be posted.":
    "عند الإيقاف لا يمكن ترحيل مستندات من هذا النوع.",
  "For warehouse names in stock lists.": "لأسماء المخازن في قوائم المخزون.",
  "The collection where your cost workflow writes the cost entries.":
    "الجدول الذي يكتب فيه workflow التكاليف قيود التكاليف.",
  "The field with each cost entry's amount.": "الحقل الذي يحتوي مبلغ كل قيد تكاليف.",
  "The events that start the workflow: a document posted, a posting cancelled, or both.":
    "الأحداث التي تشغّل الـ workflow: ترحيل مستند، أو إلغاء ترحيل، أو كلاهما.",
  "Only documents of these collections start the workflow.":
    "تشغّل الـ workflow مستندات هذه الجداول فقط.",
  "Only postings of these transaction types start the workflow.":
    "تشغّل الـ workflow ترحيلات أنواع الحركات هذه فقط.",
  "Post the document, or cancel its posting.": "ترحيل المستند، أو إلغاء ترحيله.",
  "The collection of the document to post.": "جدول المستند المراد ترحيله.",
  "The document to post, usually a variable from the trigger or an earlier node.":
    "المستند المراد ترحيله، وغالبًا متغير من الـ trigger أو من عقدة سابقة.",
  "The date of the stock moves.": "تاريخ حركات المخزون.",
  "Kept with the cancellation.": "يُحفظ مع الإلغاء.",
  "The date of the reversing stock moves. Like a posting, it cannot fall in a closed stock period.":
    "تاريخ حركات المخزون العكسية. مثل الترحيل، لا يمكن أن يقع في فترة مخزون مقفلة.",
  "Why the posting is cancelled; kept with the cancellation.":
    "سبب إلغاء الترحيل، ويُحفظ مع الإلغاء.",
  "Also list stock that is now zero.": "أظهر أيضًا المخزون الذي أصبح رصيده صفرًا.",
  "Narrow the moves by item, warehouse, transaction type and posting dates; both dates are included.":
    "صفِّ الحركات حسب الصنف والمخزن ونوع الحركة وتاريخ الترحيل؛ التاريخان داخلان في النتيجة.",
  "Checks the stock and the cost up to the end of this day.":
    "يراجع المخزون والتكاليف حتى نهاية هذا اليوم.",
  "Off: only rows with a difference. On: every row.":
    "عند الإيقاف: الصفوف التي بها فرق فقط. عند التشغيل: كل الصفوف.",
  "By default no warehouse may go below zero. A warehouse listed here may: an issue can take more than the stock on hand.":
    "افتراضيًا لا يُسمح لأي مخزن بالنزول تحت الصفر. المخزن المدرج هنا مسموح له: يمكن صرف أكثر من الرصيد المتوفر فيه.",
  "The warehouse's key, as stored in the documents' warehouse field.":
    "مفتاح المخزن كما هو مخزّن في حقل المخزن بالمستندات.",
  "Rewrite after-posting values": "إعادة كتابة قيم ما بعد الترحيل",
  "Computes again what posting wrote back (unit costs, line values, the document total) from the stock ledger, for posted documents, and lists what differs. Rewriting changes only those values: the moves, quantities and statuses stay as they are, and each change is logged.":
    "يعيد حساب ما كتبه الترحيل (تكلفة الوحدة وقيمة السطر وإجمالي المستند) من دفتر حركات المخزون للمستندات المرحّلة، ويعرض ما يختلف. إعادة الكتابة تغيّر هذه القيم فقط: تبقى الحركات والكميات والحالات كما هي، وتُسجَّل كل تغيير.",
  "Leave empty for every posted document of this profile.":
    "اتركه فارغًا لكل المستندات المرحّلة في هذا الملف.",
  Check: "فحص",
  Rewrite: "إعادة الكتابة",
  "Rewrite the values of {{count}} documents?": "إعادة كتابة قيم {{count}} من المستندات؟",
  "Workflows on the documents and lines whose values change run as after any update.":
    "تعمل سير العمل المرتبطة بالمستندات والبنود التي تتغيّر قيمها كما بعد أي تحديث.",
  "Values rewritten in {{count}} documents.": "أُعيدت كتابة القيم في {{count}} من المستندات.",
  "More than 500 documents: only the first 500 were checked. Narrow the dates.":
    "أكثر من 500 مستند: فُحص أول 500 فقط. ضيّق نطاق التواريخ.",
  "{{documents}} posted documents checked; {{changed}} with values that differ.":
    "فُحص {{documents}} من المستندات المرحّلة؛ {{changed}} منها بقيم مختلفة.",
  "Every value matches the stock ledger.": "كل القيم مطابقة لدفتر حركات المخزون.",
  "Current value": "القيمة الحالية",
  "From the stock ledger": "من دفتر حركات المخزون",
  "Stock movement summary": "ملخص حركة المخزون",
  "Stock ageing": "أعمار المخزون",
  "Average age (days)": "متوسط العمر (يوم)",
  "Oldest (days)": "الأقدم (يوم)",
  "Last issue": "آخر صرف",
  "Days since last issue": "أيام منذ آخر صرف",
  "Over {{days}}": "أكثر من {{days}}",
  "Age (days)": "العمر (يوم)",
  "Age ranges (days)": "فترات العمر (يوم)",
  "Not issued for (days)": "لم يُصرف منذ (يوم)",
  Never: "لم يُصرف",
  "No stock on hand.": "لا يوجد رصيد.",
  "The stock on hand at the end of this day, and its age on it.":
    "الرصيد في نهاية هذا اليوم، وعمره فيه.",
  "The upper end of each range, rising, such as 30, 60, 90, 120. Older stock goes in the last column.":
    "نهاية كل فترة بترتيب تصاعدي، مثل 30, 60, 90, 120. والمخزون الأقدم يظهر في العمود الأخير.",
  "Slow-moving stock: only what was not issued for this many days, or was never issued and held that long. Returns to the supplier and transfers are not issues.":
    "المخزون الراكد: ما لم يُصرف منذ هذا العدد من الأيام، أو لم يُصرف قط وبقي في المخزن هذه المدة. ولا يُعد المرتجع إلى المورد ولا التحويل صرفًا.",
  "Enter up to six rising whole numbers of days, such as 30, 60, 90, 120.":
    "أدخل حتى ستة أعداد صحيحة متزايدة من الأيام، مثل 30, 60, 90, 120.",
  "Transfers between warehouses are left out: stock keeps the age it came in with.":
    "التحويلات بين المخازن مستبعدة: يحتفظ المخزون بعمره منذ دخوله.",
  "Only stock not issued for {{days}} days or more, or never issued and held that long.":
    "المخزون الذي لم يُصرف منذ {{days}} يومًا أو أكثر، أو لم يُصرف قط وبقي هذه المدة.",
  "The stock on hand is taken from the latest receipts back, so each part is as old as the receipt it came with. Each range's value is its share of the stock value, at the moving average. Open a row to see its moves.":
    "يُنسب الرصيد إلى أحدث الاستلامات فما قبلها، فيكون عمر كل جزء عمر الاستلام الذي دخل به. وقيمة كل فترة نصيبها من قيمة المخزون بالمتوسط المتحرك. افتح الصف لعرض حركاته.",
  Opening: "رصيد أول المدة",
  Closing: "رصيد آخر المدة",
  Period: "الفترة",
  Total: "الإجمالي",
  "Opening quantity": "كمية أول المدة",
  "Opening value": "قيمة أول المدة",
  "In quantity": "كمية الوارد",
  "In value": "قيمة الوارد",
  "Out quantity": "كمية المنصرف",
  "Out value": "قيمة المنصرف",
  "Closing quantity": "كمية آخر المدة",
  "Closing value": "قيمة آخر المدة",
  "The period, both days included.": "الفترة، شاملة اليومين.",
  "By item and warehouse": "حسب الصنف والمخزن",
  "By item": "حسب الصنف",
  "By warehouse": "حسب المخزن",
  "No stock in this period.": "لا يوجد مخزون في هذه الفترة.",
  "Only the first 2,000 rows are listed; the total covers all.":
    "تُعرض أول 2,000 صف فقط؛ والإجمالي يشمل الكل.",
  "Transfers between warehouses are left out of In and Out.":
    "التحويلات بين المخازن غير محسوبة في الوارد والمنصرف.",
  "In and Out hold only the chosen transaction type; opening and closing are the whole stock.":
    "الوارد والمنصرف لنوع الحركة المختار فقط؛ أما رصيد أول المدة وآخر المدة فللمخزون كله.",
  "Values are at each move's cost when it was posted. A cancellation lowers the column of what it reverses. Open a row to see its moves.":
    "القيم بتكلفة كل حركة وقت ترحيلها. إلغاء الترحيل يُنقص العمود الذي تقع فيه الحركة الأصلية. افتح الصف لعرض حركاته.",
  "Reorder levels": "حدود إعادة الطلب",
  "Below reorder level": "أقل من حد إعادة الطلب",
  "Reorder level": "حد إعادة الطلب",
  "Reorder level reached": "الوصول إلى حد إعادة الطلب",
  "Maximum stock": "الحد الأقصى للمخزون",
  "Quantity to order": "الكمية المقترح طلبها",
  "On hand": "الرصيد الحالي",
  "On hand before": "الرصيد قبل الترحيل",
  Warehouses: "المخازن",
  "Only these warehouses start the workflow.": "لا يبدأ سير العمل إلا من هذه المخازن.",
  "Leave empty for all warehouses.": "اتركه فارغًا لكل المخازن.",
  "Runs when a posting takes an item's stock in a warehouse below its reorder level, with the quantity to order.":
    "يعمل عندما ينزل ترحيلٌ برصيد صنف في مخزن إلى أقل من حد إعادة الطلب، ومعه الكمية المقترح طلبها.",
  "Runs once when a posting takes an item's stock in a warehouse below its reorder level, after the posting is saved. It runs again only after the stock has gone back up to the level.":
    "يعمل مرة واحدة عندما ينزل ترحيلٌ برصيد صنف في مخزن إلى أقل من حد إعادة الطلب، بعد حفظ الترحيل. ولا يعمل مرة أخرى إلا بعد أن يعود الرصيد إلى الحد أو أعلى.",
  "The item already has a reorder level in this warehouse.":
    "لهذا الصنف حد إعادة طلب في هذا المخزن بالفعل.",
  "Give the reorder level.": "أدخل حد إعادة الطلب.",
  "The reorder level is negative.": "حد إعادة الطلب سالب.",
  "The maximum stock is below the reorder level.": "الحد الأقصى للمخزون أقل من حد إعادة الطلب.",
  "Give the item and the warehouse.": "أدخل الصنف والمخزن.",
  "Needs the items and warehouses in Stock settings":
    "يحتاج جدولي الأصناف والمخازن في إعدادات المخزون",
  "The reorder level and maximum stock are numbers.": "حد إعادة الطلب والحد الأقصى للمخزون أرقام.",
  "Reorder levels are set for the current items and warehouses. Delete them before choosing other collections.":
    "توجد حدود إعادة طلب للأصناف والمخازن الحالية. احذفها قبل اختيار جداول أخرى.",
};

export function registerLocale(i18n: {
  addResources: (lng: string, ns: string, resources: Record<string, string>) => unknown;
}) {
  i18n.addResources("ar-EG", NS, AR);
}
