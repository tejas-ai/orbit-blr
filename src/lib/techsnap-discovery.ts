import pg from "pg";
import crypto from "node:crypto";

const { Pool } = pg;
const BASE = "https://techsnap.in";
const TIMEOUT = 5000;
const MAX_CITY_ITEMS = 2;
const MAX_REFRESH_ITEMS = 40;
const MAX_ONLINE_EVENTS = 6;
const MAX_HACKATHONS = 32;
const MAX_CITY_HACKATHONS = 1;
const CONCURRENCY = 16;

const CITIES = [
  ["bangalore","Bengaluru","Karnataka"],["delhi","Delhi NCR","Delhi"],
  ["mumbai","Mumbai","Maharashtra"],["hyderabad","Hyderabad","Telangana"],
  ["pune","Pune","Maharashtra"],["chennai","Chennai","Tamil Nadu"],
  ["kolkata","Kolkata","West Bengal"],["ahmedabad","Ahmedabad","Gujarat"],
  ["jaipur","Jaipur","Rajasthan"],["kochi","Kochi","Kerala"],
  ["indore","Indore","Madhya Pradesh"],["nagpur","Nagpur","Maharashtra"],
  ["coimbatore","Coimbatore","Tamil Nadu"],["lucknow","Lucknow","Uttar Pradesh"],
  ["bhopal","Bhopal","Madhya Pradesh"],["chandigarh","Chandigarh","Chandigarh"]
] as const;

type Candidate = {
  url: string; kind: "events" | "hackathons"; city?: string; state?: string;
  start?: string; end?: string; venue?: string; forceOnline?: boolean;
};

function decode(s: string): string {
  return s.replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&nbsp;|&#160;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">");
}
function plain(s: string): string {
  return decode(s.replace(/<script\b[\s\S]*?<\/script>/gi," ").replace(/<style\b[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ")).replace(/\s+/g," ").trim();
}
function meta(html: string, name: string): string {
  const tags=html.match(/<meta\b[^>]*>/gi)||[];
  for(const tag of tags){
    const key=tag.match(/\b(?:name|property)=["']([^"']+)["']/i)?.[1];
    const value=tag.match(/\bcontent=["']([^"']*)["']/i)?.[1];
    if(key?.toLowerCase()===name.toLowerCase()&&value)return decode(value);
  }
  return "";
}
function getAnchors(html: string): Array<{href:string;label:string}> {
  const out:Array<{href:string;label:string}>=[];
  for(const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)){
    const href=m[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if(href)out.push({href:decode(href),label:plain(m[2])});
  }
  return out;
}
export function trustedTechsnapUrl(raw:string,base?:string):URL {
  const value=new URL(raw,base);
  const host=value.hostname.toLowerCase();
  const allowed=host==="techsnap.in"||host.endsWith(".techsnap.in");
  if(value.protocol!=="https:"||!allowed||value.username||value.password||value.port){
    throw new Error("Discovery fetch blocked: URL is outside the trusted Techsnap HTTPS domain");
  }
  return value;
}

async function fetchText(url: string): Promise<string> {
  // Never follow a feed-provided or page-provided URL to another host. This
  // keeps compromised event listings from turning the scheduled importer
  // into an SSRF proxy.
  let current=trustedTechsnapUrl(url);
  for(let hop=0;hop<5;hop++){
    const response=await fetch(current.toString(),{
      headers:{ "User-Agent":"ORBIT-BLR-Discovery/1.0 (+https://orbit-blr.vercel.app)","Accept":"text/calendar,text/html,*/*" },
      redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(TIMEOUT)
    });
    if(response.status>=300&&response.status<400){
      const location=response.headers.get("location");
      await response.body?.cancel().catch(()=>{});
      if(!location)throw new Error("Techsnap redirect has no Location header");
      current=trustedTechsnapUrl(location,current.toString());
      continue;
    }
    if(!response.ok){
      await response.body?.cancel().catch(()=>{});
      throw new Error("HTTP "+response.status+" at "+current.toString());
    }
    return response.text();
  }
  throw new Error("Too many redirects while fetching Techsnap source");
}
function parseIcsDate(raw:string):string|null {
  const m=raw.trim().match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})?(\d{2})?(\d{2})?(Z)?$/);
  if(!m)return null;
  return new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+(m[4]||0)-(m[7]?0:5),+(m[5]||0)-(m[7]?0:30),+(m[6]||0))).toISOString();
}
function parseCalendar(body:string,city:string,state:string):Candidate[]{
  const unfolded=body.replace(/\r?\n[ \t]/g,"");
  return unfolded.split(/BEGIN:VEVENT/i).slice(1).flatMap(record=>{
    const fields:Record<string,string>={};
    for(const line of (record.split(/END:VEVENT/i)[0]||"").split(/\r?\n/)){
      const i=line.indexOf(":");if(i<1)continue;
      const key=line.slice(0,i).split(";")[0].toUpperCase();
      if(["DTSTART","DTEND","URL","LOCATION"].includes(key))fields[key]=line.slice(i+1).trim();
    }
    if(!fields.URL||!fields.DTSTART)return [];
    const start=parseIcsDate(fields.DTSTART);
    let end=parseIcsDate(fields.DTEND||fields.DTSTART);
    if(!start)return [];
    if(!end||Date.parse(end)<=Date.parse(start))end=new Date(Date.parse(start)+2*3600000).toISOString();
    if(Date.parse(end)<=Date.now())return [];
    return [{url:new URL(fields.URL,BASE).toString(),kind:"events" as const,city,state,start,end,venue:fields.LOCATION}];
  });
}
function external(raw:string,base:string):string|null{
  try{
    const u=new URL(raw,base);
    if(u.protocol!=="https:"||u.username||u.password||u.hostname==="techsnap.in"||u.hostname.endsWith(".techsnap.in"))return null;
    const host=u.hostname.toLowerCase();
    if(host==="localhost"||host.endsWith(".local")||host==="::1"||host==="0.0.0.0")return null;
    if(/^10\./.test(host)||/^127\./.test(host)||/^192\.168\./.test(host)||/^169\.254\./.test(host))return null;
    const private172=host.match(/^172\.(\d+)\./);
    if(private172&&Number(private172[1])>=16&&Number(private172[1])<=31)return null;
    return u.toString();
  }catch{return null;}
}
async function resolveRegistrationUrl(raw:string,base:string):Promise<string|null>{
  let current:URL;
  try{current=new URL(raw,base);}catch{return null;}
  if(current.protocol!=="https:"||current.username||current.password)return null;
  const direct=external(current.toString(),base);
  if(direct)return direct;
  if(!(current.hostname==="techsnap.in"||current.hostname.endsWith(".techsnap.in")))return null;

  // Only request the trusted Techsnap redirector. Inspect each Location header
  // manually instead of following an arbitrary third-party redirect on the server.
  for(let hop=0;hop<4;hop++){
    try{
      let response=await fetch(current.toString(),{
        method:"HEAD",redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(TIMEOUT),
        headers:{"User-Agent":"ORBIT-BLR-Discovery/1.0 (+https://orbit-blr.vercel.app)"}
      });
      if(response.status===405||response.status===501){
        await response.body?.cancel().catch(()=>{});
        response=await fetch(current.toString(),{
          method:"GET",redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(TIMEOUT),
          headers:{"User-Agent":"ORBIT-BLR-Discovery/1.0 (+https://orbit-blr.vercel.app)","Range":"bytes=0-0"}
        });
      }
      const location=response.headers.get("location");
      await response.body?.cancel().catch(()=>{});
      if(!location)return null;
      let next:URL;
      try{next=new URL(location,current);}catch{return null;}
      if(next.protocol!=="https:"||next.username||next.password)return null;
      const externalTarget=external(next.toString(),current.toString());
      if(externalTarget)return externalTarget;
      if(!(next.hostname==="techsnap.in"||next.hostname.endsWith(".techsnap.in")))return null;
      current=next;
    }catch{return null;}
  }
  return null;
}
function slug(s:string):string{return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,76);}
function cityFrom(s:string):{city:string|null;state:string|null}{
  const pairs=[
    ["Rajpura","Punjab",["rajpura"]],["Hamirpur","Himachal Pradesh",["hamirpur"]],["Patiala","Punjab",["patiala"]],
    ["Bengaluru","Karnataka",["bengaluru","bangalore"]],["Delhi NCR","Delhi",["delhi ncr","new delhi","gurugram","gurgaon","noida","faridabad","ghaziabad","delhi"]],
    ["Mumbai","Maharashtra",["mumbai","bombay"]],["Hyderabad","Telangana",["hyderabad"]],
    ["Pune","Maharashtra",["pune"]],["Chennai","Tamil Nadu",["chennai","madras"]],
    ["Kolkata","West Bengal",["kolkata","calcutta"]],["Ahmedabad","Gujarat",["ahmedabad"]],
    ["Jaipur","Rajasthan",["jaipur"]],["Kochi","Kerala",["kochi","cochin"]],
    ["Indore","Madhya Pradesh",["indore"]],["Nagpur","Maharashtra",["nagpur"]],
    ["Coimbatore","Tamil Nadu",["coimbatore"]],["Lucknow","Uttar Pradesh",["lucknow"]],
    ["Bhopal","Madhya Pradesh",["bhopal"]],["Chandigarh","Chandigarh",["chandigarh"]],
    ["Mysuru","Karnataka",["mysuru","mysore"]],["Surat","Gujarat",["surat"]]
  ] as const;
  for(const [city,state,aliases] of pairs){
    if(aliases.some(a=>new RegExp("\\b"+a.replace(/[.*+?^$()|[\]\\]/g,"\\$&")+"\\b","i").test(s)))return {city,state};
  }
  return {city:null,state:null};
}
function parseIsoFromJsonLd(html:string):{start:string;end:string}|null{
  for(const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{
      const data=JSON.parse(block[1]);
      const list=Array.isArray(data)?data:[data];
      for(const item of list){
        const start=item.startDate,end=item.endDate;
        if(start&&Date.parse(start)>0&&Date.parse(start)>Date.now()){
          const startIso=new Date(start).toISOString();
          const endIso=end&&Date.parse(end)>Date.parse(start)?new Date(end).toISOString():new Date(Date.parse(startIso)+2*3600000).toISOString();
          return {start:startIso,end:endIso};
        }
      }
    }catch{}
  }
  const start=meta(html,"event:start_time")||meta(html,"startDate");
  const end=meta(html,"event:end_time")||meta(html,"endDate");
  if(start&&Date.parse(start)>0){
    const a=new Date(start).toISOString();
    const b=end&&Date.parse(end)>Date.parse(start)?new Date(end).toISOString():new Date(Date.parse(a)+2*3600000).toISOString();
    return {start:a,end:b};
  }
  return null;
}
function parseTextDate(s:string):{start:string;end:string}|null{
  const m=s.match(/(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s*(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})/i);
  if(!m)return null;
  const month=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(m[2].slice(0,3).toLowerCase());
  if(month<0)return null;
  const start=new Date(Date.UTC(+m[3],month,+m[1],3,30));
  const end=new Date(start.getTime()+2*3600000);
  return {start:start.toISOString(),end:end.toISOString()};
}
async function calendarRange(html:string,candidate:Candidate):Promise<{start:string;end:string;venue?:string}|null>{
  const calendar=getAnchors(html).find(item=>{
    try{return new URL(item.href,candidate.url).pathname.endsWith(".ics");}catch{return false;}
  });
  if(!calendar)return null;
  const calendarUrl=new URL(calendar.href,candidate.url).toString();
  const parsed=parseCalendar(await fetchText(calendarUrl),candidate.city||"",candidate.state||"");
  const first=parsed[0];
  return first?{start:first.start!,end:first.end!,venue:first.venue}:null;
}
function category(name:string,desc:string,kind:Candidate["kind"]):string{
  if(kind==="hackathons")return "Hackathons";
  const s=(name+" "+desc).toLowerCase();
  if(/\b(ai|genai|machine learning|llm|agentic)\b/.test(s))return "AI & ML";
  if(/\b(cloud|aws|azure|kubernetes|devops)\b/.test(s))return "Cloud";
  if(/cyber|security|ctf/.test(s))return "Cybersecurity";
  if(/data science|analytics/.test(s))return "Data Science";
  if(/robot|iot|embedded/.test(s))return "Robotics";
  if(/startup|founder|venture|pitch/.test(s))return "Startup";
  if(/workshop|bootcamp|masterclass/.test(s))return "Workshops";
  if(/meetup|networking|community/.test(s))return "Networking";
  return "Developer";
}
type EventData={
  id:string;slug:string;name:string;category:string;organizer:string;description:string;
  start:string;end:string;city:string|null;state:string|null;format:"online"|"hybrid"|"in_person";
  venue:string;area:string;free:boolean;price:"free"|"paid"|"unknown";
  registration:string;status:string;kind:"events"|"hackathons";sources:string[];notes:string;
  deadline:string|null;address:string|null;hackathonDetails:Record<string,unknown>|null;
};
async function readDetail(candidate:Candidate):Promise<EventData|null>{
  const html=await fetchText(candidate.url);
  const heading=html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]||"";
  const name=plain(heading).replace(/\s*\|\s*Techsnap.*$/i,"").trim();
  if(name.length<5)return null;
  const body=plain(html),description=meta(html,"og:description")||meta(html,"description")||name;
  const links=getAnchors(html);
  const officialAnchor=links.find(x=>/organiser's event page|organizer's event page/i.test(x.label));
  const registerAnchor=links.find(x=>/register on the organiser's site|register on the organizer's site/i.test(x.label));
  const official=external(officialAnchor?.href||registerAnchor?.href||"",candidate.url);
  const registration=await resolveRegistrationUrl(registerAnchor?.href||officialAnchor?.href||"",candidate.url);
  if(!official||!registration)return null;
  const jsonDate=parseIsoFromJsonLd(html);
  let range=candidate.start&&candidate.end?{start:candidate.start,end:candidate.end}:null;
  let calendarVenue:string|undefined;
  if(!range){
    try{
      const fromCalendar=await calendarRange(html,candidate);
      if(fromCalendar){range={start:fromCalendar.start,end:fromCalendar.end};calendarVenue=fromCalendar.venue;}
    }catch{}
  }
  if(!range)range=jsonDate;
  if(!range&&candidate.kind==="events")range=parseTextDate(description+" "+body);
  if(!range||Date.parse(range.end)<=Date.now()||Date.parse(range.end)<=Date.parse(range.start))return null;
  const locationLine=body.match(/(?:Location|Venue)\s*[:\-]?\s*([^.!|]{3,240})/i)?.[1]||"";
  const locationContext=[locationLine,candidate.venue,meta(html,"place"),meta(html,"event:location"),description].filter(Boolean).join(" ");
  const detailLocation=cityFrom(locationContext);
  const found=detailLocation.city?detailLocation:{city:candidate.city||null,state:candidate.state||null};
  const online=candidate.forceOnline===true||(/\bonline\b|\bvirtual\b/i.test(description+" "+body)&&!found.city);
  const hybrid=/\bhybrid\b/i.test(description+" "+body);
  const format=hybrid?"hybrid":online?"online":"in_person";
  const city=format==="online"?null:found.city,state=format==="online"?null:found.state;
  const free=/free to attend|admission:\s*free|standard:\s*free|general admission:\s*free/i.test(body);
  const price=free?"free":/(?:ticket|admission|registration|entry)\s+(?:fee|price)\s*[:\-]?\s*(?:₹|INR|Rs\.?)/i.test(body)?"paid":"unknown";
  const deadlineText=body.match(/(?:applications?\s+(?:close(?:d|s)?|deadline)|registration\s+(?:close(?:d|s)?|deadline))\s*(?:on|:)?\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i)?.[1];
  const deadline=deadlineText?new Date(deadlineText+" 23:59:59 GMT+0530"):null;
  const team=body.match(/Teams?\s+of\s+(\d+)\s+to\s+(\d+)/i);
  const eligibility=body.match(/Open to\s*:?\s*([^.!|]+)/i)?.[1]?.trim();
  const hackathonDetails=candidate.kind==="hackathons"?{
    ...(team?{team_size:team[1]+"–"+team[2]}:{}),
    ...(deadline?{application_deadline:deadline.toISOString()}:{}),
    ...(eligibility?{eligibility:eligibility.slice(0,255)}:{})
  }:null;
  const closed=/registration closed|applications closed|sold out|fully booked/i.test(body)||(deadline&&deadline.getTime()<Date.now())||false;
  const waiting=/waitlist/i.test(body);
  const approval=/subject to approval|approval required|host approval/i.test(body);
  const status=closed?"closed":waiting?"waitlist":approval?"approval_required":"open";
  const cityInArea=city||(online?"Online":"India");
  const venueLine=body.match(/([^.!]{2,100}?)\s+—\s+[^.!]{2,160},\s*(?:India|[A-Z][a-z]+)/)?.[1]?.trim();
  const place=calendarVenue||candidate.venue||meta(html,"place")||meta(html,"event:location")||venueLine||(online?"Online":city||"Venue to be announced");
  const id="evt-ts-"+crypto.createHash("sha256").update(candidate.url).digest("hex").slice(0,20);
  return {
    id,slug:slug(name)+"-"+id.slice(-6),name,category:category(name,description,candidate.kind),
    organizer:body.match(/Organised by\s+([^.!|]+)/i)?.[1]?.trim()||"Community organiser",
    description:description.slice(0,2800),start:range.start,end:range.end,city,state,format,
    venue:place,area:cityInArea,free,price,registration, status,kind:candidate.kind,
    sources:[candidate.url,official],
    notes:"Discovered from Techsnap's India-wide event index. The event detail page links to the organiser's own event page and registration page. Reconfirm date, eligibility and admission terms with the organiser. Perks remain unverified unless separately evidenced.",
    deadline:deadline?deadline.toISOString():null,
    address:city?body.match(/(?:Venue|Address)\s*:\s*([^.!]+)/i)?.[1]?.slice(0,450)||null:null,
    hackathonDetails
  };
}
async function saveEvent(pool:pg.Pool,event:EventData):Promise<"created"|"updated"|"skipped">{
  const old=await pool.query(
    "SELECT id,registration_url,source_urls FROM events WHERE registration_url=$1 OR slug=$2 OR (LOWER(name)=LOWER($3) AND start_at::date=$4::date) LIMIT 1",
    [event.registration,event.slug,event.name,event.start]
  );
  if(old.rows[0]){
    const row=old.rows[0],sources=Array.isArray(row.source_urls)?row.source_urls:[];
    if(row.registration_url!==event.registration&&!sources.includes(event.sources[0]))return "skipped";
    await pool.query(
      "UPDATE events SET name=$2,category=$3,organizer=$4,description=$5,start_at=$6,end_at=$7,venue=$8,area=$9,address=COALESCE($10,address),is_in_person=$11,is_free=CASE WHEN $12='unknown' THEN is_free ELSE $13 END,registration_url=$14,registration_status=$15,approval_required=$16,city=CASE WHEN $17='online' THEN NULL ELSE COALESCE($18,city) END,state=CASE WHEN $17='online' THEN NULL ELSE COALESCE($19,state) END,event_format=$17,event_type=$20,price_status=CASE WHEN $12='unknown' AND price_status IS NOT NULL THEN price_status ELSE $12 END,source_urls=$21::jsonb,verification_notes=$22,hackathon_details=COALESCE($23::jsonb,hackathon_details),last_verified_at=NOW(),updated_at=NOW() WHERE id=$1",
      [row.id,event.name,event.category,event.organizer,event.description,event.start,event.end,event.venue,event.area,event.address,event.format!=="online",event.price,event.free,event.registration,event.status,event.status==="approval_required",event.format,event.city,event.state,event.kind,JSON.stringify(event.sources),event.notes,JSON.stringify(event.hackathonDetails)]
    );
    return "updated";
  }
  await pool.query(
    "INSERT INTO events (id,slug,name,category,organizer,description,start_at,end_at,timezone,venue,area,address,is_in_person,is_free,registration_url,registration_status,approval_required,goodies_status,certificate_status,food_status,source_urls,verification_notes,last_verified_at,publication_status,who_should_attend,topics_covered,agenda,featured,city,state,event_format,event_type,price_status,fee_amount,fee_currency,fee_is_from,hackathon_details,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Asia/Kolkata',$9,$10,$11,$12,$13,$14,$15,$16,'unverified','unverified','unverified',$17::jsonb,$18,NOW(),'published','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,FALSE,$19,$20,$21,$22,$23,$24,'INR',FALSE,$25::jsonb,NOW(),NOW())",
    [event.id,event.slug,event.name,event.category,event.organizer,event.description,event.start,event.end,event.venue,event.area,event.address,event.format!=="online",event.free,event.registration,event.status,event.status==="approval_required",JSON.stringify(event.sources),event.notes,event.city,event.state,event.format,event.kind,event.price,null,JSON.stringify(event.hackathonDetails)]
  );
  return "created";
}
export async function runTechsnapDiscovery():Promise<Record<string,unknown>>{
  const connection=process.env.DATABASE_URL?.trim();
  if(!connection)throw new Error("DATABASE_URL is missing");
  const pool=new Pool({connectionString:connection,max:3,ssl:{rejectUnauthorized:false}});
  const startedAt=new Date().toISOString();
  const errors:string[]=[];
  let feedRecords=0,pagesChecked=0,created=0,updated=0,skipped=0;
  try{
    await pool.query("ALTER TABLE events ADD COLUMN IF NOT EXISTS city VARCHAR(128); ALTER TABLE events ADD COLUMN IF NOT EXISTS state VARCHAR(128); ALTER TABLE events ADD COLUMN IF NOT EXISTS event_format VARCHAR(24); ALTER TABLE events ADD COLUMN IF NOT EXISTS event_type VARCHAR(24); ALTER TABLE events ADD COLUMN IF NOT EXISTS price_status VARCHAR(24); ALTER TABLE events ADD COLUMN IF NOT EXISTS fee_amount NUMERIC(12,2); ALTER TABLE events ADD COLUMN IF NOT EXISTS fee_currency VARCHAR(8); ALTER TABLE events ADD COLUMN IF NOT EXISTS fee_is_from BOOLEAN NOT NULL DEFAULT FALSE; ALTER TABLE events ADD COLUMN IF NOT EXISTS hackathon_details JSONB; CREATE TABLE IF NOT EXISTS event_discovery_runs (id BIGSERIAL PRIMARY KEY,started_at TIMESTAMPTZ NOT NULL,completed_at TIMESTAMPTZ NOT NULL,feed_records INTEGER NOT NULL,pages_checked INTEGER NOT NULL,created_count INTEGER NOT NULL,updated_count INTEGER NOT NULL,skipped_count INTEGER NOT NULL,errors JSONB NOT NULL DEFAULT '[]'::jsonb)");
    await pool.query("UPDATE events SET city='Rajpura',state='Punjab',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-techacks-5-chitkara-rajpura-20270115'; UPDATE events SET registration_status='closed',approval_required=FALSE WHERE id='evt-hft-excel-mec-kochi-20270102'; UPDATE events SET city='Hamirpur',state='Himachal Pradesh',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-hack-6-csec-nit-hamirpur-20270122'; UPDATE events SET city='Kochi',state='Kerala',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-hft-excel-mec-kochi-20270102'; UPDATE events SET city='Kochi',state='Kerala',event_type='events',event_format='in_person',price_status='free' WHERE id='evt-globalai-nights-kochi-20261217'; UPDATE events SET city='Bengaluru',state='Karnataka',event_type='events',event_format='hybrid',price_status='free' WHERE id='evt-ksug-ai-india-13-hpe-20261219'; UPDATE events SET city='Mumbai',state='Maharashtra',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-quasar-5-mumbai-20270123'; UPDATE events SET city='Pune',state='Maharashtra',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-innerve-11-ait-pune-20270129'; UPDATE events SET city='Kolkata',state='West Bengal',event_type='hackathons',event_format='in_person',price_status='free' WHERE id='evt-diversion-2k27-iem-kolkata-20270306'");
    const knownRows=await pool.query(
      "SELECT source_urls,city,state,event_type,category,event_format FROM events WHERE publication_status='published' AND end_at>NOW() AND source_urls::text LIKE '%techsnap.in/%' ORDER BY last_verified_at ASC NULLS FIRST,start_at ASC"
    );
    const known=new Set<string>();
    const refreshCandidates:Candidate[]=[];
    for(const row of knownRows.rows){
      const sources=Array.isArray(row.source_urls)?row.source_urls:[];
      const source= sources.find((url:unknown)=>typeof url==="string"&&(url.startsWith(BASE+"/events/")||url.startsWith(BASE+"/hackathons/")));
      if(typeof source!=="string")continue;
      known.add(source);
      if(refreshCandidates.length<MAX_REFRESH_ITEMS){
        const kind=row.event_type==="hackathons"||row.category==="Hackathons"?"hackathons":"events";
        refreshCandidates.push({
          url:source,kind,
          city:typeof row.city==="string"?row.city:undefined,
          state:typeof row.state==="string"?row.state:undefined,
          forceOnline:row.event_format==="online"
        });
      }
    }

    const feeds=await Promise.all(CITIES.map(async([slug,city,state])=>{
      try{return parseCalendar(await fetchText(BASE+"/events/city/"+slug+"/calendar.ics"),city,state);}
      catch(error){errors.push(city+": "+String(error));return [] as Candidate[];}
    }));
    const all=feeds.flat();feedRecords=all.length;
    const perCity=new Map<string,Candidate[]>();
    for(const candidate of all){
      if(known.has(candidate.url))continue;
      const key=candidate.city||"Other";
      const values=perCity.get(key)||[];
      values.push(candidate);perCity.set(key,values);
    }
    const candidates:Candidate[]=[...refreshCandidates];
    for(const values of perCity.values())candidates.push(...values.sort((a,b)=>Date.parse(a.start||"")-Date.parse(b.start||"")).slice(0,MAX_CITY_ITEMS));

    // Add online technology meetups and workshops, which do not appear in city calendars.
    try{
      const onlineIndex=await fetchText(BASE+"/events/topic/online-events");
      const uniqueOnline=new Set<string>();
      for(const match of onlineIndex.matchAll(/href=["'](\/events\/[^"'?#]+)["']/gi)){
        if(/\/events\/(city|topic|submit|this-week|this-weekend|calendar)/i.test(match[1]))continue;
        const url=new URL(match[1],BASE).toString();
        if(!known.has(url)&&!uniqueOnline.has(url)&&!candidates.some(item=>item.url===url)){
          uniqueOnline.add(url);candidates.push({url,kind:"events",forceOnline:true});
        }
        if(uniqueOnline.size>=MAX_ONLINE_EVENTS)break;
      }
    }catch(error){errors.push("Online events index: "+String(error));}

    const hackathonIndexes=await Promise.all([
      fetchText(BASE+"/hackathons/open-now").catch(error=>{errors.push("Open hackathons index: "+String(error));return "";}),
      ...CITIES.map(async([slug])=>fetchText(BASE+"/hackathons/city/"+slug).catch(error=>{errors.push("Hackathon city "+slug+": "+String(error));return "";}))
    ]);
    const unique=new Set<string>();
    const openIndex=hackathonIndexes[0]||"";
    for(const match of openIndex.matchAll(/href=["'](\/hackathons\/[^"'?#]+)["']/gi)){
      if(/\/hackathons\/(city|topic|submit|this-week|this-weekend|open-now|online|near-me|students|ai|healthcare|climate|cybersecurity|hardware|web3|fintech)/i.test(match[1]))continue;
      const url=new URL(match[1],BASE).toString();
      if(!known.has(url)&&!unique.has(url)){unique.add(url);candidates.push({url,kind:"hackathons"});}
      if(unique.size>=MAX_HACKATHONS)break;
    }
    for(let i=1;i<hackathonIndexes.length;i++){
      const [,city,state]=CITIES[i-1];
      let added=0;
      for(const match of (hackathonIndexes[i]||"").matchAll(/href=["'](\/hackathons\/[^"'?#]+)["']/gi)){
        if(/\/hackathons\/(city|topic|submit|this-week|this-weekend|open-now|online|near-me|students|ai|healthcare|climate|cybersecurity|hardware|web3|fintech)/i.test(match[1]))continue;
        const url=new URL(match[1],BASE).toString();
        if(!known.has(url)&&!unique.has(url)){unique.add(url);candidates.push({url,kind:"hackathons",city,state});added++;}
        if(added>=MAX_CITY_HACKATHONS)break;
      }
    }

    let cursor=0;
    const workers=Array.from({length:Math.min(CONCURRENCY,candidates.length)},async()=>{
      while(cursor<candidates.length){
        const candidate=candidates[cursor++];
        try{
          const event=await readDetail(candidate);
          if(!event){skipped++;continue;}
          pagesChecked++;
          const action=await saveEvent(pool,event);
          if(action==="created")created++;else if(action==="updated")updated++;else skipped++;
        }catch(error){skipped++;if(errors.length<30)errors.push(candidate.url+": "+String(error));}
      }
    });
    await Promise.all(workers);
    const report={success:true,startedAt,completedAt:new Date().toISOString(),cityCalendars:CITIES.length,feedRecords,candidatePages:candidates.length,pagesChecked,created,updated,skipped,errors:errors.slice(0,30)};
    await pool.query(
      "INSERT INTO event_discovery_runs (started_at,completed_at,feed_records,pages_checked,created_count,updated_count,skipped_count,errors) VALUES ($1,NOW(),$2,$3,$4,$5,$6,$7::jsonb)",
      [startedAt,feedRecords,pagesChecked,created,updated,skipped,JSON.stringify(errors.slice(0,30))]
    );
    return report;
  }finally{await pool.end();}
}
