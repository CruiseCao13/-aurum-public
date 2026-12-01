import {z} from 'zod';
import {currencies,isDate} from '../core.ts';

export const exchangeVersion='aurum-exchange-draft-0.1';
export const exchangeLimit=2*1024*1024;
export const exchangeHash=z.string().regex(/^[a-fA-F0-9]{64}$/);
const id=z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const label=z.string().trim().min(1).max(180);
const text=(max:number)=>z.string().max(max);
const notes=z.array(text(500)).max(250);
const day=z.iso.date().refine(isDate);
const month=z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const currency=z.enum(currencies);
const institute=z.enum(['POSB','DBS','DBS/POSB','DBS / POSB','OCBC','SMRT','Tiger','TIGER']);
const money=z.string().regex(/^-?(0|[1-9]\d{0,17})(?:\.\d{1,2})?$/);
const amount=money.nullable();
const precision=z.string().regex(/^-?(0|[1-9]\d{0,17})(?:\.\d{1,16})?$/);
const page=z.number().int().min(1).max(1024);
const clock=z.union([z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/),z.iso.datetime({offset:true})]);
const zone=z.string().min(1).max(80).refine(value=>{
  try {new Intl.DateTimeFormat('en',{timeZone:value});return true;}
  catch {return false;}
});
const classification=z.union([label,z.strictObject({
  type:label,category:label.optional(),reference:id.optional(),transfer_ref:id.optional(),
  counterparty_account_id:id.optional(),fx_rate:precision.optional()
}),z.null()]);
const source=z.strictObject({
  id,filename:z.string().min(1).max(200),sha256:exchangeHash,institution:institute,type:label,period_start:day,period_end:day,
  pages:z.union([page,z.array(page).min(1).max(1024)]),duplicate_filenames:z.array(text(200)).max(20).optional()
});
const account=z.strictObject({
  id,institution:institute,type:z.enum(['bank','broker']),currency,name:z.string().trim().min(1).max(80),
  masked_suffix:z.string().regex(/^[*xX• -]{0,12}\d{1,4}$/).nullable(),
  ownership:z.enum(['personal','joint','custodial','unknown']).optional(),
  ownership_share:z.union([z.string().regex(/^(?:0(?:\.\d{1,6})?|1(?:\.0{1,6})?)$/),z.number().min(0).max(1),z.null()]).optional()
});
const statement=z.strictObject({
  source_id:id,account_id:id,period_start:day,period_end:day,opening:amount,closing:amount,
  withdrawals:amount,deposits:amount,row_count:z.number().int().min(0).max(1000),
  source_totals:z.tuple([amount,amount]),reconciled:z.boolean().nullable(),
  page_checks:z.array(z.strictObject({page,opening:amount,closing:amount,computed:amount,pass:z.boolean().nullable()})).max(1024).optional(),
  filename:text(200).optional(),sha256:exchangeHash.optional()
});
const transaction=z.strictObject({
  id,account_id:id,posted_date:day.nullable(),value_date:day.nullable().optional(),activity_date:day.nullable(),
  activity_time:clock.nullable(),currency,amount:money,description:text(180),details:z.array(text(300)).max(32),
  reported_balance:amount,computed_balance:amount,source_id:id,page,source_row:z.number().int().min(1).max(10000),classification
});
const payroll=z.strictObject({
  source_id:id,deposit_account_id:id,pay_period:month,credit_date:day.nullable(),currency,
  gross:amount,deductions_signed:amount,net:amount,reconciled:z.boolean().nullable(),
  components:z.array(z.strictObject({label,earned_period:month,reported_dys_hrs:precision.nullable(),
    amount,source_page:page})).max(250),
  bank_match_status:label,posting_policy:label
});
const position=z.strictObject({
  symbol:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/),quantity:precision.nullable(),
  cost_price:precision.nullable(),close_price:precision.nullable(),market_value:amount,unrealized_pnl:amount,
  currency,source_id:id,page,as_of:day,account_id:id
});
const dividends=z.strictObject({source_id:id,page,date:day,symbol:label,phase:label,gross:amount,tax:amount,net:amount,currency,account_id:id});
const fx=z.strictObject({date:day,base:currency,quote:currency,rate:precision,source_page:page});
const scalar=z.union([text(500),z.boolean(),z.null(),z.number().safe()]);
const cells=z.record(z.string().min(1).max(100),scalar);
const broker=z.strictObject({
  source_id:id,account_id:id,as_of:day,base_currency:currency,
  beginning_nav:amount,ending_nav:amount,beginning_cash_base:amount,ending_cash_base:amount,
  stock_value_base:amount,accrued_dividend_base:amount,
  cash_by_currency:z.array(z.strictObject({currency,opening:amount,closing:amount})).max(16),
  cash_report:z.union([cells,z.array(cells).max(250),text(500),z.null()]),
  positions:z.array(position).max(250),dividends:z.array(dividends).max(250),trades:z.array(cells).max(1000),
  trade_history_status:label,fx:z.array(fx).max(250),rounding_notes:notes
});

export const exchangeSchema=z.strictObject({
  schema_version:z.literal(exchangeVersion),status:label,base_currency:currency,timezone:zone,
  sources:z.array(source).min(1).max(100),accounts:z.array(account).min(1).max(80),
  bank_statements:z.array(statement).max(100),bank_transactions:z.array(transaction).max(1200),
  payroll:z.array(payroll).max(100),broker_statements:z.array(broker).max(100),review_notes:notes
});
export type Exchange= z.infer<typeof exchangeSchema>;
export type ExchangeBankRow=Exchange['bank_transactions'][number];
export type ExchangeBroker=Exchange['broker_statements'][number];
export type ExchangeSource=Exchange['sources'][number];

export const exchangeAlias=z.strictObject({alias:id,account:text(400),institution:label,
  currency,type:z.enum(['bank','broker']),suffix:account.shape.masked_suffix});
export const exchangePosition=z.strictObject({
  symbol:position.shape.symbol,quantity:position.shape.quantity,currency,sourcePage:page,
  cost:amount,marketValue:amount,unrealized:amount
});
export const exchangeBrokerSnapshot=z.strictObject({
  account:text(400),asOf:day,currency,nav:amount,cash:amount,stock:amount,accrued:amount,observedEquity:amount,difference:amount,
  cashByCurrency:broker.shape.cash_by_currency,positions:z.array(exchangePosition),history:label
});
export type ExchangeBrokerSnapshot=z.infer<typeof exchangeBrokerSnapshot>;

export const exchangeDocument=z.strictObject({
  sourceHash:exchangeHash.optional(),sourceDataHash:exchangeHash.optional(),packageId:exchangeHash.optional(),start:day.optional(),end:day.optional(),
  accounts:z.array(exchangeAlias).optional(),issue:z.array(label).optional(),
  broker:exchangeBrokerSnapshot.optional(),packageVersion:z.literal(exchangeVersion).optional(),
  payrollDetail:payroll.optional()
});
