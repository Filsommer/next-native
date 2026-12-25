"use client";

import { memo, useRef, useState } from "react";
import Link from "next/link";
import { isNative } from "@next-native/core/platform";
import { BadgeCheck, Bookmark, ChevronDown, Heart, MessageCircle, Plus, Repeat2, Search } from "lucide-react";
import { authors, photos, samples, topics, type Author, type Post, type Topic } from "./posts";
import { DesktopRails, QuickPost } from "./desktop";
import { keepDraft, publish, toggle, useTimeline, type Reaction } from "./store";

type Screen = "home" | "search" | "saved" | "activity" | "profile";
const titles = { search: "Search", saved: "Bookmarks", activity: "Activity", profile: "Profile" };

function Avatar({ author, size = 46 }: { author: Author; size?: number }) {
  const [, , background, skin, hair] = authors[author];
  const long = author === "mira" || author === "pia" || author === "aki";
  return (
    <>
      <img className="portrait" src={photos[author]} alt="" loading="lazy" width={size} height={size} />
      <svg className="avatar-art" aria-hidden width={size} height={size} viewBox="0 0 48 48" style={{ flexShrink: 0 }}>
        <circle cx="24" cy="24" r="24" fill={background} />
        <path d={long ? "M9 34V19C9 0 39 0 39 19V34Z" : "M11 20V14C11 1 36 2 36 14V20Z"} fill={hair} />
        <path d="M7 41Q10 32 24 32Q38 32 41 41A24 24 0 0 1 7 41Z" fill={hair} />
        <rect x="20" y="26" width="8" height="11" rx="4" fill={skin} />
        <ellipse cx="24" cy="21" rx="11" ry="12" fill={skin} />
        <path d={long ? "M12 19Q12 6 25 7Q36 8 36 18Q27 18 23 12Q18 19 12 19Z" : "M12 17Q9 7 24 6Q37 5 36 17L30 12Q26 16 12 17Z"} fill={hair} />
        <path d="M20 21v1m8-1v1m-6 5q2 2 4 0" fill="none" stroke="#351c16" strokeLinecap="round" strokeWidth="1.6" />
      </svg>
    </>
  );
}

function Byline({ author, age }: { author: Author; age?: string }) {
  const [name, handle] = authors[author];
  return <div className="byline">
    <strong>{name}</strong>
    {author !== "you" && <BadgeCheck aria-label="Verified" size={17} fill="#1d9bf0" stroke="#000" />}
    <span>@{handle}{age && " · " + age}</span>
  </div>;
}

function count(n = 0) {
  return n > 999 ? (Math.round(n / 100) / 10) + "K" : n || "";
}

type RowProps = {
  post: Post;
  flags?: Partial<Record<Reaction, boolean>>;
  replies: number;
  compose: (id: string) => void;
};

const Row = memo(function Row({ post, flags, compose, replies }: RowProps) {
  return (
    <article className="post">
      <Avatar author={post.author} />
      <div className="copy">
        <Byline author={post.author} age={post.age} />
        <p>{post.text}</p>
        {post.art && <img className="art" src={post.art[0]} alt={post.art[1]} />}
        {post.quote && <div className="quote">
          <Byline author={post.quote.author} />
          <p>{post.quote.text}</p>
        </div>}
        <div className="actions">
          <button aria-label="Reply" onClick={() => compose(post.id)}>
            <MessageCircle size={19} />{count((post.replies || 0) + replies)}
          </button>
          <button aria-label="Repost" aria-pressed={!!flags?.reposted} className="repost" onClick={() => toggle(post.id, "reposted")}>
            <Repeat2 size={21} />{count((post.reposts || 0) + Number(!!flags?.reposted))}
          </button>
          <button aria-label="Like" aria-pressed={!!flags?.liked} className="like" onClick={() => toggle(post.id, "liked")}>
            <Heart size={19} fill={flags?.liked ? "currentColor" : "none"} />{count((post.likes || 0) + Number(!!flags?.liked))}
          </button>
          <button aria-label="Bookmark" aria-pressed={!!flags?.saved} className="save" onClick={() => toggle(post.id, "saved")}>
            <Bookmark size={19} fill={flags?.saved ? "currentColor" : "none"} />
          </button>
        </div>
      </div>
    </article>
  );
});

function Composer({ reply, dismiss }: { reply?: Post; dismiss: () => void }) {
  const state = useTimeline();
  const [text, setText] = useState(reply?.id === state.replyTo ? state.draft : "");
  function submit() {
    if (!text.trim() || text.length > 280) return;
    publish(text.trim(), reply?.id);
    dismiss();
  }
  return <section className="composer" role="dialog" aria-label="Compose">
    <div className="compose-bar">
      <button onClick={() => { keepDraft(text, reply?.id); dismiss(); }}>Close</button>
      <span>{280 - text.length}</span>
      <button className="blue-btn" disabled={!text.trim() || text.length > 280} onClick={submit}>{reply ? "Reply" : "Post"}</button>
    </div>
    {reply && <div className="quote"><Byline author={reply.author} /><p>{reply.text}</p></div>}
    <div className="write">
      <Avatar author="you" />
      <textarea aria-label="Post text" autoFocus maxLength={280} value={text} placeholder={reply ? "Write a reply" : "What’s happening?"}
        onChange={event => setText(event.target.value)} />
    </div>
    <p className="note">Posts stay on this device.</p>
  </section>;
}

type FeedProps = { posts: Post[]; compose: RowProps["compose"]; empty?: string };
function Feed({ posts, compose, empty }: FeedProps) {
  const state = useTimeline();
  const [shown, setShown] = useState(6);
  if (!posts.length) return <p className="note">{empty}</p>;
  return <>
    {posts.slice(0, shown).map(post =>
      <Row key={post.id} post={post} compose={compose} flags={state.flags[post.id]}
        replies={state.posts.filter(item => item.replyTo === post.id).length} />
    )}
    {shown < posts.length && <button className="more" onClick={() => setShown(shown + 6)}>Show more posts</button>}
  </>;
}

function Home({ posts, compose, postRequest }: FeedProps & { postRequest: number }) {
  const { following } = useTimeline();
  const [active, setActive] = useState(0);
  const pager = useRef<HTMLDivElement>(null);
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  function select(index: number) {
    const element = pager.current;
    if (!element) return;
    if (index === active) panes.current[index]?.scrollTo({ top: 0, behavior: "smooth" });
    element.scrollTo({ left: index * element.clientWidth, behavior: isNative ? "smooth" : "instant" });
  }
  function inTopic(post: Post, topic: Topic) {
    if (topic === "For you") return true;
    if (topic === "Following") return following.includes(post.author);
    return post.topic === topic;
  }
  return <>
    <header className="mast">
      <Link href="/profile" aria-label="Your profile"><Avatar author="you" size={36} /></Link>
      <h1>Timeline</h1>
      <Link href="/search" aria-label="Find posts"><Search size={22} /></Link>
    </header>
    <div className="topics" role="tablist" aria-label="Feeds">
      {topics.map((topic, index) =>
        <button key={topic} role="tab" aria-selected={active === index} aria-controls={"panel-" + index}
          onClick={() => select(index)}>{topic}{!index && <ChevronDown size={16} />}</button>
      )}
    </div>
    <div className="pager" ref={pager} data-testid="pager" onScroll={event => {
      const element = event.currentTarget;
      const width = element.clientWidth;
      if (width > 0) {
        const index = Math.round(element.scrollLeft / width);
        if (index >= 0 && index < topics.length && index !== active) setActive(index);
      }
    }}>
      {topics.map((topic, index) =>
        <div key={topic} ref={el => { panes.current[index] = el; }} className="pane" role="tabpanel"
          aria-label={topic} aria-hidden={active !== index} id={"panel-" + index}>
          {index === 0 && <QuickPost request={postRequest} />}
          <Feed posts={posts.filter(post => inTopic(post, topic))} compose={compose}
            empty="Follow an account to see its posts here." />
        </div>
      )}
    </div>
  </>;
}

export function Timeline({ screen }: { screen: Screen }) {
  const { posts, flags } = useTimeline();
  const [query, setQuery] = useState("");
  const [composer, setComposer] = useState<string | null>(null);
  const [postRequest, setPostRequest] = useState(0);
  const all = [...posts, ...samples];
  const term = query.trim().toLowerCase();
  const visible = all.filter(post => {
    switch (screen) {
      case "search": return [post.text, ...authors[post.author].slice(0, 2), post.topic].join(" ").toLowerCase().includes(term);
      case "saved": return flags[post.id]?.saved;
      case "activity": return flags[post.id]?.liked || flags[post.id]?.reposted;
      case "profile": return post.author === "you" || flags[post.id]?.reposted;
      default: return true;
    }
  });
  const hints = {
    saved: "Tap the bookmark on a post to keep it here.",
    profile: "Your posts, replies and reposts will appear here.",
    activity: "Posts you like or repost will appear here.",
    search: "No posts match your search."
  };
  return <>
    <DesktopRails compose={() => setPostRequest(n => n + 1)} />
    <main className="shell">
      {screen === "home" ? <Home posts={all} compose={setComposer} postRequest={postRequest} /> : <>
        <h1>{titles[screen]}</h1>
        {screen === "search" && <input className="find" type="search" aria-label="Search posts" placeholder="Search posts or people"
          value={query} onChange={event => setQuery(event.target.value)} />}
        <div className="section-scroll">
          {postRequest > 0 && <QuickPost request={postRequest} collapsible />}
          {screen === "profile" && <div className="profile"><Avatar author="you" size={62} /><Byline author="you" /></div>}
          <Feed posts={visible} compose={setComposer} empty={hints[screen]} />
        </div>
      </>}
      <button className="new-post" aria-label="New post" onClick={() => setComposer("")}><Plus size={32} strokeWidth={1.7} /></button>
      {composer !== null && <Composer reply={all.find(post => post.id === composer)} dismiss={() => setComposer(null)} />}
    </main>
  </>;
}
