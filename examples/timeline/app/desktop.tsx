"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BadgeCheck, Bell, Bookmark, CircleEllipsis, Compass, Ellipsis, Feather, FilePenLine, Hash, Image as ImageIcon, Smile,
  House, MessageCircle, Phone, Rocket, Search, User, X,
} from "lucide-react";
import { authors, following, photos, samples, type Author, type Post } from "./posts";
import { publish, toggle, toggleFollowing, useTimeline } from "./store";

const navigation = [
  ["Home", House, "/"], ["Explore", Compass, "/search"], ["Notifications", Bell, "/activity"],
  ["Chat", MessageCircle], ["Calls", Phone], ["Search", Search], ["Subscription", BadgeCheck],
  ["History", Bookmark, "/saved"], ["Creator Studio", Rocket], ["Articles", FilePenLine],
  ["Profile", User, "/profile"], ["More", CircleEllipsis],
] as const;

const news = [
  ["sky", "Designers turn the northern lights into a pocket-sized night sky", "Design · 16.4K posts"],
  ["route", "Next.js developers take their apps offline on the morning commute", "Technology · 7.5K posts"],
  ["photos", "City lights inspire a new wave of lock screen art", "Photography · 4.1K posts"],
];
const trends = [
  ["Trending in Germany", "Next.js"], ["Technology · Trending", "React"],
  ["Trending in Germany", "Sky"], ["Trending in Germany", "Keyboard"],
  ["Photography · Trending", "Lights"], ["Travel · Trending", "Train"],
];
const people = Object.keys(authors) as Author[];
const suggested = people.filter(who => who !== "you" && !following.includes(who));
const gallery = samples.flatMap(post => post.art ? [post.art] : []);

export function QuickPost({ request, collapsible }: { request: number; collapsible?: boolean }) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<Post["art"]>();
  const [picker, setPicker] = useState("");
  const [closedRequest, setClosedRequest] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const valid = !!text.trim() || !!photo;
  useEffect(() => {
    if (!request) return;
    const input = field.current;
    input?.form?.scrollIntoView({ block: "start", inline: "start", behavior: "instant" });
    input?.focus({ preventScroll: true });
  }, [request]);
  function insert(value: string) {
    const el = field.current;
    if (!el) return;
    const { selectionStart: start, selectionEnd: end } = el;
    const updated = text.slice(0, start) + value + text.slice(end);
    if (updated.length > 280) return;
    setText(updated);
    setPicker("");
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(start + value.length, start + value.length));
  }
  function close() {
    setPicker("");
    if (collapsible) setClosedRequest(request);
  }
  if (collapsible && closedRequest === request) return null;
  return <form className="desk-compose" aria-label="New post" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    publish(text.trim(), undefined, photo);
    setText("");
    setPhoto(undefined);
    close();
  }}>
    <img className="desk-face" src={photos.you} alt="" width="40" height="40" />
    <div className="desk-compose-body">
      {collapsible && <button type="button" className="desk-icon desk-close" aria-label="Close editor" onClick={close}><X size={18} /></button>}
      <textarea aria-label="Post on your timeline" ref={field} rows={1} placeholder="What’s happening?"
        value={text} maxLength={280} onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape") picker ? setPicker("") : close();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
        }} />
      {photo && <div className="desk-attached">
        <img src={photo[0]} alt={photo[1]} />
        <button type="button" className="desk-icon" aria-label="Remove photo" onClick={() => setPhoto(undefined)}><X size={16} /></button>
      </div>}
      {picker === "photo" && <div className="desk-picker">{gallery.map(art =>
        <button key={art[0]} type="button" onClick={() => { setPhoto(art); setPicker(""); }}>
          <img src={art[0]} alt={art[1]} />
        </button>)}</div>}
      {picker === "emoji" && <div className="desk-picker">{["✨", "💚", "😂", "🌅", "☕", "🙌", "🚀"].map(symbol =>
        <button key={symbol} type="button" onClick={() => insert(symbol)}>{symbol}</button>)}</div>}
      <div className="desk-tools">
        <button type="button" className="desk-icon" aria-label="Choose a photo" aria-expanded={picker === "photo"}
          onClick={() => setPicker(picker === "photo" ? "" : "photo")}><ImageIcon size={20} /></button>
        <button type="button" className="desk-icon" aria-label="Insert emoji" aria-expanded={picker === "emoji"}
          onClick={() => setPicker(picker === "emoji" ? "" : "emoji")}><Smile size={20} /></button>
        <button type="button" className="desk-icon" aria-label="Insert hashtag" onClick={() => insert("#")}><Hash size={20} /></button>
        <span className="desk-remaining">{text && 280 - text.length}</span>
        <button className="desk-submit" disabled={!valid}>Post</button>
      </div>
    </div>
  </form>;
}

function Identity({ who }: { who: Author }) {
  const [name, handle] = authors[who];
  return <>
    <img className="desk-face" loading="lazy" src={photos[who]} alt="" width="40" height="40" />
    <span className="desk-id">
      <strong><span>{name}</span><BadgeCheck size={16} fill="#1d9bf0" stroke="#000" aria-hidden /></strong>
      <span>@{handle}</span>
    </span>
  </>;
}

function Person({ who }: { who: Author }) {
  const on = useTimeline().following.includes(who);
  return <div className="desk-person">
    <Identity who={who} />
    <button className="desk-follow" aria-pressed={on} aria-label={(on ? "Unfollow " : "Follow ") + authors[who][0]}
      onClick={() => toggleFollowing(who)}>{on ? "Following" : "Follow"}</button>
  </div>;
}

function Results({ posts }: { posts: Post[] }) {
  const { flags } = useTimeline();
  if (!posts.length) return <p className="desk-hint">No matching posts. Try a name, topic or phrase.</p>;
  return posts.map(item => <article className="desk-result" key={item.id}>
    <div className="desk-person">
      <Identity who={item.author} />
      <button className="desk-icon" aria-label="Bookmark" aria-pressed={!!flags[item.id]?.saved}
        onClick={() => toggle(item.id, "saved")}>
        <Bookmark size={18} fill={flags[item.id]?.saved ? "currentColor" : "none"} />
      </button>
    </div>
    <p>{item.text}</p>
    {item.quote && <blockquote>{item.quote.text}</blockquote>}
    {item.art && <img className="desk-picture" src={item.art[0]} alt={item.art[1]} />}
  </article>);
}

export function DesktopRails({ compose }: { compose: () => void }) {
  const path = usePathname();
  const { posts, flags, following } = useTimeline();
  const [panel, setPanel] = useState("");
  const [query, setQuery] = useState("");
  const [newsOpen, setNewsOpen] = useState(true);
  const [extra, setExtra] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const all = [...posts, ...samples];
  const story = news.find(([, title]) => title === panel);
  const term = query.trim().toLowerCase().replace(/^@/, "");
  const matches = term ? all.filter(post =>
    [post.text, post.quote?.text, post.topic, ...authors[post.author].slice(0, 2)].join(" ").toLowerCase().includes(term)
  ) : [];
  function search(value: string) {
    setQuery(value);
    setPanel("Search");
  }
  useEffect(() => {
    if (panel) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [panel]);

  return <>
    <button className="duo-actions" aria-label="More actions" aria-haspopup="dialog"
      onClick={() => setPanel("More actions")}><CircleEllipsis size={25} aria-hidden /></button>
    <aside className="desk-left" aria-label="Account navigation">
      <Link href="/" className="desk-logo" aria-label="Timeline home">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeWidth="3" aria-hidden>
          <path stroke="currentColor" d="M3 4h18M12 12h8M12 20h4" />
          <path stroke="#52baff" d="M5 11v9" />
        </svg>
        <span>Timeline</span>
      </Link>
      <nav className="desk-nav">
        {navigation.map(([label, Icon, href]) => {
          const selected = href === path;
          const content = <><Icon size={25} strokeWidth={2} fill={selected && label === "Home" ? "currentColor" : "none"} aria-hidden />
            <span>{label}</span></>;
          return href
            ? <Link className="desk-link" key={label} href={href} aria-label={label} aria-current={selected ? "page" : undefined}>{content}</Link>
            : <button className="desk-link" key={label} aria-label={label} onClick={() => setPanel(label)}>{content}</button>;
        })}
      </nav>
      <button className="desk-post" aria-label="Post" onClick={compose}><Feather size={22} /><span>Post</span></button>
      <Link className="desk-me" href="/profile" aria-label="View my profile"><Identity who="you" /><Ellipsis size={19} /></Link>
    </aside>
    <aside className="desk-right" aria-label="Discover">
      <form className="desk-search" role="search" onSubmit={event => { event.preventDefault(); search(query); }}>
        <Search size={18} aria-hidden />
        <input aria-label="Search timeline" value={query} placeholder="Search" onChange={event => setQuery(event.target.value)} />
        {query && <button className="desk-icon" type="button" aria-label="Clear search" onClick={() => setQuery("")}><X size={16} /></button>}
      </form>
      {term ? <section className="desk-card">
        <h2>Search results</h2>
        <Results posts={matches.slice(0, 3)} />
        {matches.length > 3 && <button className="desk-more" onClick={() => search(query)}>Show all {matches.length} posts</button>}
      </section> : <>
        {newsOpen && <section className="desk-card">
          <h2>Today’s News<button className="desk-icon" aria-label="Hide news" onClick={() => setNewsOpen(false)}><X size={15} /></button></h2>
          {news.map(([id, title, description]) => {
            const post = samples.find(item => item.id === id);
            return <button key={id} className="desk-headline" onClick={() => setPanel(title)}>
              <span><strong>{title}</strong><small>{post?.age} ago · {description}</small></span>
              {post?.art && <img loading="lazy" src={post.art[0]} alt="" width="56" height="56" />}
            </button>;
          })}
        </section>}
        <section className="desk-card">
          <h2>What’s happening</h2>
          {trends.filter(([, word]) => !hidden.includes(word)).slice(0, extra ? trends.length : 4).map(([category, word]) =>
            <div className="desk-trend" key={word}>
              <button onClick={() => search(word)}><small>{category}</small><strong>{word}</strong></button>
              <button className="desk-icon" title="Hide trend" aria-label={"Hide trend " + word} onClick={() => setHidden([...hidden, word])}><Ellipsis size={16} /></button>
            </div>)}
          {trends.length - hidden.length > 4 && <button className="desk-more" onClick={() => setExtra(!extra)}>{extra ? "Show less" : "Show more"}</button>}
          {!!hidden.length && <button className="desk-more" onClick={() => setHidden([])}>Restore hidden trends</button>}
        </section>
        <section className="desk-card">
          <h2>Who to follow</h2>
          {suggested.map(who => <Person who={who} key={who} />)}
          <button className="desk-more" onClick={() => setPanel("Subscription")}>Show more</button>
        </section>
      </>}
    </aside>
    <dialog className="desk-panel" ref={dialog} onClose={() => setPanel("")} aria-labelledby="desk-title"
      onClick={event => { if (event.target === event.currentTarget) setPanel(""); }}>
      <div>
        <h2 id="desk-title">{panel}<button className="desk-icon" aria-label="Close" onClick={() => setPanel("")}><X size={20} /></button></h2>
        {panel === "More actions" && navigation.map(([label, Icon, href]) =>
          !href && label !== "More" && <button key={label} className="desk-action" onClick={() => setPanel(label)}>
            <Icon size={20} aria-hidden />{label}
          </button>
        )}
        {story && <Results posts={samples.filter(item => item.id === story[0])} />}
        {panel === "Subscription" && <>
          <p className="desk-hint">Following {following.length} accounts</p>
          {people.filter(who => who !== "you").map(who => <Person who={who} key={who} />)}
        </>}
        {panel === "Search" && <>
          <input className="desk-field" type="search" placeholder="Search posts or people" value={query}
            aria-label="Find posts" onChange={event => setQuery(event.target.value)} />
          <Results posts={term ? matches : samples.slice(0, 3)} />
        </>}
        {panel === "Creator Studio" && <>
          <p className="desk-hint">{posts.length} posts · {Object.values(flags).filter(item => item.liked).length} likes given · {following.length} following</p>
          <button className="desk-more" onClick={() => { dialog.current?.close(); compose(); }}>Create a post</button>
          {!!posts.length && <Results posts={posts} />}
        </>}
        {panel === "Articles" && <>
          <p className="desk-hint">Draft an article in this tab.</p>
          <textarea className="desk-field" rows={8} placeholder="Start writing…" value={draft} onChange={event => setDraft(event.target.value)} />
          <p className="desk-hint">{draft.trim() ? draft.trim().split(/\s+/).length : 0} words</p>
        </>}
        {(panel === "Chat" || panel === "Calls") && <>
          <p className="desk-hint">{panel === "Chat" ? "No conversations yet." : "No recent calls."} This local timeline has no messaging service.</p>
          <button className="desk-more" onClick={() => setPanel("Subscription")}>View people</button>
        </>}
        {panel === "More" && <>
          <Link className="desk-more" href="/saved">Bookmarks</Link>
          <button className="desk-more" onClick={() => { setNewsOpen(!newsOpen); setPanel(""); }}>{newsOpen ? "Hide news" : "Show news"}</button>
          <button className="desk-more" onClick={() => setPanel("Subscription")}>Manage following</button>
        </>}
      </div>
    </dialog>
  </>;
}
