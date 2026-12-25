"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Drawer } from "@base-ui/react/drawer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  BadgeCheck,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Ellipsis,
  Grid3X3,
  Heart,
  Images,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Search,
  Send,
  X,
} from "lucide-react";
import { Avatar, people } from "./people";
import { posts, stories, library, pictures, type Post } from "./data";
import { change, toggle, useSocial } from "./state";

function User({ user, sub }: { user: number; sub?: string }) {
  return (
    <div className="username">
      <div className="row handle">
        {people[user].id}
        {user > 0 && user < 5 && <BadgeCheck size={16} color="#0c1014" fill="#35a7ff" strokeWidth={2} />}
      </div>
      {sub && <div className="muted">{sub}</div>}
    </div>
  );
}
function Author({ user, sub }: { user: number; sub?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="row person" onClick={() => setOpen(true)}>
        <Avatar user={user} />
        <User user={user} sub={sub} />
      </button>
      {open && (
        <Sheet title={people[user].id} close={() => setOpen(false)}>
          <Profile user={user} />
        </Sheet>
      )}
    </>
  );
}
function Follow({ user }: { user: number }) {
  const { following } = useSocial();
  if (!user) return null;
  const on = following.includes(user);
  return (
    <button className="accent" onClick={() => change({ following: toggle(following, user) })}>
      {on ? "Following" : "Follow"}
    </button>
  );
}
function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <Drawer.Root
      defaultOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Drawer.Portal>
        <Drawer.Backdrop className="sheet-backdrop" />
        <Drawer.Viewport className="sheet-viewport">
          <Drawer.Popup className="sheet">
            <div className="sheet-head">
              <div className="sheet-handle" aria-hidden />
              <div className="row sheet-title">
                <Drawer.Title>{title}</Drawer.Title>
                <Drawer.Close className="icon" aria-label="Close">
                  <X size={21} />
                </Drawer.Close>
              </div>
            </div>
            <Drawer.Content className="sheet-body">{children}</Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
function GhostTitle({ title }: { title: string }) {
  return (
    <div className="row head">
      <Link aria-label="Back home" href="/" className="icon">
        <ArrowLeft />
      </Link>
      <h1>{title}</h1>
    </div>
  );
}
function Suggestions() {
  const [all, setAll] = useState(false);
  return (
    <aside className="suggest">
      <div className="row line">
        <Link href="/profile" className="row person">
          <Avatar user={0} size={48} />
          <User user={0} sub={people[0].name} />
        </Link>
        <Link href="/profile" className="accent">
          Profile
        </Link>
      </div>
      <div className="row line suggestion-label">
        <strong>Suggested for you</strong>
        <button onClick={() => setAll(!all)}>{all ? "See less" : "See all"}</button>
      </div>
      {(all ? [5, 6, 7, 10, 8, 11, 9] : [5, 6, 7, 10, 8]).map((user, i) => (
        <div key={user} className="row line suggestion">
          <Author user={user} sub={i === 2 ? "Followed by ines.rocha" : "Suggested for you"} />
          <Follow user={user} />
        </div>
      ))}
      <p className="credits">
        Moments · Local demo
        <br />
        Built with Next Native
      </p>
    </aside>
  );
}
function Stories() {
  const { seen, story } = useSocial();
  const [active, setActive] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [loved, setLoved] = useState<number[]>([]);
  const remaining = useRef(5500);
  useEffect(() => {
    if (active !== null && !seen.includes(active)) change({ seen: [...seen, active] });
  }, [active, seen]);
  useEffect(() => {
    remaining.current = 5500;
  }, [active]);
  useEffect(() => {
    if (active === null || paused) return;
    const start = performance.now();
    const id = setTimeout(() => setActive(active < people.length - 1 ? active + 1 : null), remaining.current);
    return () => {
      clearTimeout(id);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [active, paused]);
  return (
    <>
      <div className="stories">
        {people.map((p, i) => (
          <button
            className="story"
            key={p.id}
            onClick={() => {
              setPaused(false);
              setActive(i);
            }}
          >
            <div className={"ring" + (i === 0 ? " own" : seen.includes(i) ? " seen" : "")}>
              <Avatar user={i} size={72} />
              {i === 0 && (
                <span className="plus">
                  <Plus color="#101214" strokeWidth={3} size={16} />
                </span>
              )}
            </div>
            <span className="story-name">{i ? p.id : "Your story"}</span>
          </button>
        ))}
      </div>
      {active !== null && (
        <Sheet title="Story" close={() => setActive(null)}>
          <div className="story-view" key={active}>
            <img
              className="cover"
              alt={people[active].id + " story"}
              src={pictures[active ? stories[active] : story]}
            />
            <div className="story-progress">
              <div className={paused ? "still" : ""} />
            </div>
            <div className="row story-who">
              <Avatar user={active} size={32} />
              <b>{people[active].id}</b>
              <button
                className="icon"
                aria-label={paused ? "Play" : "Pause"}
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play /> : <Pause />}
              </button>
            </div>
            <button
              aria-label="Previous story"
              className="prev-area"
              onClick={() => setActive(active ? active - 1 : null)}
            />
            <button
              aria-label="Next story"
              className="next-area"
              onClick={() => setActive(active < people.length - 1 ? active + 1 : null)}
            />
            <button
              className="icon story-heart"
              aria-label="Like story"
              onClick={() => setLoved(toggle(loved, active))}
            >
              <Heart fill={loved.includes(active) ? "#ff3040" : "none"} />
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}
function Carousel({ post, onLike }: { post: Post; onLike: () => void }) {
  const [index, setIndex] = useState(0);
  const [heart, setHeart] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const lastTap = useRef(0);
  useEffect(() => {
    if (!heart) return;
    const id = setTimeout(() => setHeart(0), 680);
    return () => clearTimeout(id);
  }, [heart]);
  function next(n: number) {
    const node = strip.current;
    if (node) node.scrollTo({ left: node.clientWidth * n, behavior: "smooth" });
  }
  function tap() {
    const now = Date.now();
    if (now - lastTap.current < 360) {
      onLike();
      setHeart(now);
      lastTap.current = 0;
    } else lastTap.current = now;
  }
  return (
    <div className="media">
      <div
        ref={strip}
        className="carousel"
        onScroll={(e) => {
          const s = e.currentTarget;
          if (s.clientWidth)
            setIndex(Math.max(0, Math.min(post.photos.length - 1, Math.round(s.scrollLeft / s.clientWidth))));
        }}
      >
        {post.photos.map((f, i) => (
          <img
            key={f}
            onClick={tap}
            className="slide"
            src={pictures[f]}
            alt={post.place + " photo " + (i + 1)}
            draggable={false}
          />
        ))}
      </div>
      {heart !== 0 && (
        <div className="burst">
          <Heart size={100} fill="#fff" strokeWidth={0} />
        </div>
      )}
      {post.photos.length > 1 && (
        <>
          <span className="counter">
            {index + 1}/{post.photos.length}
          </span>
          {index > 0 && (
            <button className="step prev" aria-label="Previous photo" onClick={() => next(index - 1)}>
              <ChevronLeft size={18} />
            </button>
          )}
          {index < post.photos.length - 1 && (
            <button className="step next" aria-label="Next photo" onClick={() => next(index + 1)}>
              <ChevronRight size={18} />
            </button>
          )}
          <div className="row dots">
            {post.photos.map((f, i) => (
              <button
                aria-label={"Photo " + (i + 1)}
                key={f}
                onClick={() => next(i)}
                className={index === i ? "dot active" : "dot"}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
function Comments({ post }: { post: Post }) {
  const { comments, drafts } = useSocial();
  const value = drafts[post.id] ?? "";
  const mine = comments[post.id] || [];
  function submit() {
    if (!value.trim()) return;
    change({
      comments: { ...comments, [post.id]: [...mine, value.trim()] },
      drafts: { ...drafts, [post.id]: "" },
    });
  }
  return (
    <div className="discussion">
      <div className="comment row">
        <Avatar user={post.user} size={33} />
        <p>
          <b>{people[post.user].id}</b> {post.caption}
        </p>
      </div>
      {post.user !== 0 && (
        <div className="comment row">
          <Avatar user={7} size={33} />
          <p>
            <b>sofia.jpg</b> I need to go here 🤍
          </p>
        </div>
      )}
      {mine.map((text, i) => (
        <div className="comment row" key={i}>
          <Avatar user={0} size={33} />
          <p>
            <b>{people[0].id}</b> {text}
          </p>
        </div>
      ))}
      <div className="comment row">
        <Avatar user={0} size={33} />
        <input
          aria-label="Comment"
          placeholder="Add a comment…"
          value={value}
          onChange={(e) => change({ drafts: { ...drafts, [post.id]: e.target.value } })}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        <button disabled={!value.trim()} className="accent" onClick={submit}>
          Post
        </button>
      </div>
    </div>
  );
}
function Card({ post, clip = false, playing = false }: { post: Post; clip?: boolean; playing?: boolean }) {
  const [panel, setPanel] = useState("");
  const [sent, setSent] = useState(false);
  const { liked, saved, comments, shared } = useSocial();
  const like = liked.includes(post.id),
    save = saved.includes(post.id);
  const count = (comments[post.id]?.length || 0) + (post.user === 0 ? 0 : 1);
  function pressLike() {
    change({ liked: toggle(liked, post.id) });
  }
  function pressSave() {
    change({ saved: toggle(saved, post.id) });
  }
  return (
    <article className={clip ? "reel" : "card"}>
      <div className="row line post-head">
        <Author user={post.user} sub={post.place} />
        <small>{post.time}</small>
        <button className="icon" aria-label="More options" onClick={() => setPanel("Post options")}>
          <Ellipsis size={22} />
        </button>
      </div>
      {post.video ? (
        <div className="movie">
          {playing || !clip ? (
            <video
              key={post.video}
              playsInline
              muted
              autoPlay={playing}
              loop
              controls
              poster={pictures[post.photos[0]]}
              src={post.video}
            />
          ) : (
            <img alt={post.place} className="cover" src={pictures[post.photos[0]]} />
          )}
        </div>
      ) : (
        <Carousel
          post={post}
          onLike={() => {
            if (!like) pressLike();
          }}
        />
      )}
      <div className="row actions">
        <button
          aria-label={like ? "Unlike" : "Like"}
          data-native-haptic="light" aria-pressed={like}
          className="icon"
          onClick={pressLike}
        >
          <Heart size={26} fill={like ? "#ff3040" : "none"} color={like ? "#ff3040" : "currentColor"} />
        </button>
        <button className="icon" aria-label="Comments" onClick={() => setPanel("Comments")}>
          <MessageCircle size={25} />
        </button>
        <button
          className="icon"
          aria-label="Share"
          onClick={() => {
            setPanel("Send locally");
            setSent(false);
          }}
        >
          <Send size={25} />
        </button>
        <button
          className="icon push"
          aria-label={save ? "Unsave" : "Save"}
          data-native-haptic="light" aria-pressed={save}
          onClick={pressSave}
        >
          <Bookmark size={26} fill={save ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="words">
        <strong>{(post.likes + Number(like)).toLocaleString("en-US")} likes</strong>
        <p>
          <b>{people[post.user].id}</b> {post.caption}
        </p>
        <button className="muted" onClick={() => setPanel("Comments")}>
          {count ? "View " + count + " comment" + (count === 1 ? "" : "s") : "Add a comment…"}
        </button>
      </div>
      {panel && (
        <Sheet title={panel} close={() => setPanel("")}>
          {panel === "Comments" ? (
            <Comments post={post} />
          ) : panel === "Post options" ? (
            <div className="options">
              <button
                data-native-haptic="light" className="save-post"
                onClick={() => {
                  pressSave();
                  setPanel("");
                }}
              >
                {save ? "Remove from saved" : "Save post"}
              </button>
              <button onClick={() => setPanel("About this post")}>About this post</button>
            </div>
          ) : panel === "About this post" ? (
            <p className="note">
              {post.place} · {post.time} · Moments demo
              {post.video && (
                <>
                  <br />
                  {post.video === "/falls.mp4"
                    ? "Gullfoss waterfall in Iceland by Alexander Grebenkov"
                    : "Small waterfall by Editor"}{" "}
                  · CC BY 3.0 · Cropped and shortened
                </>
              )}
            </p>
          ) : sent ? (
            <p className="note">Added to your local chat.</p>
          ) : (
            <div className="discussion">
              <p className="muted">Demo chats stay on this device.</p>
              {[1, 2, 3, 4, 5].map((u) => (
                <button
                  key={u}
                  className="row person recipient"
                  onClick={() => {
                    change({ shared: { ...shared, [u]: [...(shared[u] || []), post.photos[0]] } });
                    setSent(true);
                  }}
                >
                  <Avatar user={u} />
                  <User user={u} />
                  <Send size={18} />
                </button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </article>
  );
}
export function HomeFeed() {
  const { following, own } = useSocial();
  const [mode, setMode] = useState("For you");
  const [choose, setChoose] = useState(false);
  const [limit, setLimit] = useState(4);
  const feed = [...own, ...posts].filter((p) => mode === "For you" || following.includes(p.user));
  return (
    <div className="feed-shell">
      <section className="feed">
        <header className="row phone-head">
          <Link href="/create" aria-label="Create" className="icon circle">
            <Plus size={27} />
          </Link>
          <button onClick={() => setChoose(true)} className="feed-title">
            Moments
            <span className="row">
              {mode}
              <ChevronDown size={14} />
            </span>
          </button>
          <Link href="/notifications" aria-label="Notifications" className="icon circle">
            <Heart size={24} />
          </Link>
        </header>
        <div className="row modes">
          {["For you", "Following"].map((m) => (
            <button key={m} className={mode === m ? "" : "muted"} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
        </div>
        <Stories />
        <div className="posts">
          {feed.slice(0, limit).map((p) => (
            <Card key={p.id} post={p} />
          ))}
          {limit < feed.length ? (
            <button className="more accent" onClick={() => setLimit(limit + 4)}>
              Load more posts
            </button>
          ) : (
            <p className="caught">
              {feed.length ? "You’re all caught up." : "Follow people to see their posts here."}
            </p>
          )}
        </div>
      </section>
      <Suggestions />
      {choose && (
        <Sheet title="Feed" close={() => setChoose(false)}>
          <div className="options">
            {["For you", "Following"].map((m) => (
              <button
                key={m}
                onClick={() => {
                  setMode(m);
                  setChoose(false);
                }}
              >
                {m}
                {mode === m && <Check size={18} />}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
function Grid({ items }: { items: Post[] }) {
  const [detail, setDetail] = useState<Post | null>(null);
  return (
    <>
      <div className="photo-grid">
        {items.map((p) => (
          <button key={p.id} aria-label={"Open " + p.place} onClick={() => setDetail(p)}>
            <img src={pictures[p.photos[0]]} alt={p.place} />
            {p.video ? <Clapperboard size={19} /> : p.photos.length > 1 ? <Images size={19} /> : null}
          </button>
        ))}
      </div>
      {detail && (
        <Sheet title="Post" close={() => setDetail(null)}>
          <Card post={detail} />
        </Sheet>
      )}
    </>
  );
}
export function Explore() {
  const [q, setQ] = useState("");
  const { own } = useSocial();
  const term = q.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(term);
  const items = [...own, ...posts].filter((p) =>
    matches([p.caption, p.place, people[p.user].id, ...p.photos].join(" ")),
  );
  const found = term
    ? people.map((u, i) => (matches(u.id + " " + u.name) ? i : -1)).filter((i) => i >= 0)
    : [];
  return (
    <section className="page">
      <div className="row search">
        <Search size={20} />
        <input
          aria-label="Search"
          value={q}
          placeholder="Search people and places"
          onChange={(e) => setQ(e.target.value)}
        />
        {q && (
          <button className="icon" aria-label="Clear" onClick={() => setQ("")}>
            <X size={20} />
          </button>
        )}
      </div>
      {found.map((u) => (
        <div key={u} className="row line suggestrow">
          <Author user={u} sub={people[u].name} />
          <Follow user={u} />
        </div>
      ))}
      <Grid items={items} />
      {!items.length && !found.length && <p className="note">No results. Try Kyoto or Sofia.</p>}
    </section>
  );
}
export function Profile({ user = 0 }: { user?: number }) {
  const { own, saved, following } = useSocial();
  const [bookmarks, setBookmarks] = useState(false);
  const all = [...own, ...posts];
  const mine = all.filter((p) => p.user === user);
  const visible = bookmarks ? all.filter((p) => saved.includes(p.id)) : mine;
  return (
    <section className="page">
      {!user && (
        <div className="row head">
          <h1>{people[user].id}</h1>
          <Link aria-label="New post" className="icon" href="/create">
            <Plus />
          </Link>
        </div>
      )}
      <div className="bio">
        <div className="row line stats">
          <Avatar user={user} size={79} />
          <span>
            <b>{mine.length}</b>posts
          </span>
          <span>
            <b>{821 + user * 78 + Number(following.includes(user))}</b>followers
          </span>
          <span>
            <b>{user ? 272 : following.length}</b>following
          </span>
        </div>
        <div className="row line">
          <strong>{people[user].name}</strong>
          <Follow user={user} />
        </div>
        <p>{user ? "Photos from the road." : "Berlin · Photos, film and the occasional run."}</p>
      </div>
      {!user && (
        <div className="row grid-tabs">
          <button
            className={!bookmarks ? "selected" : ""}
            aria-label="My posts"
            onClick={() => setBookmarks(false)}
          >
            <Grid3X3 size={23} />
          </button>
          <button
            className={bookmarks ? "selected" : ""}
            aria-label="Saved posts"
            onClick={() => setBookmarks(true)}
          >
            <Bookmark size={23} />
          </button>
        </div>
      )}
      <Grid items={visible} />
      {visible.length === 0 && (
        <p className="note">{bookmarks ? "Save a post to see it here." : "No posts yet."}</p>
      )}
    </section>
  );
}
export function Activity() {
  return (
    <section className="page">
      <GhostTitle title="Notifications" />
      <h2>This week</h2>
      {[3, 6, 2, 4, 7, 5].map((u, i) => (
        <div className="row event" key={u}>
          <Avatar user={u} size={46} />
          <p>
            <b>{people[u].id}</b> {i % 2 ? "started following you." : "liked your post."}{" "}
            <small>{i + 1}h</small>
          </p>
          {i % 2 ? <Follow user={u} /> : <img width={44} height={44} src="/run.jpg" alt="Your run" />}
        </div>
      ))}
    </section>
  );
}
export function Create() {
  const [photo, setPhoto] = useState(library[0]);
  const [caption, setCaption] = useState("");
  const { own } = useSocial();
  const router = useRouter();
  function publish(story: boolean) {
    if (story) change({ story: photo });
    else
      change({
        own: [
          {
            user: 0,
            id: "local" + Date.now(),
            photos: [photo],
            caption: caption.trim(),
            likes: 0,
            time: "now",
            place: "Camera roll",
          },
          ...own,
        ],
      });
    router.replace("/");
  }
  return (
    <section className="page">
      <GhostTitle title="Create" />
      <div className="row preview">
        <img src={pictures[photo]} alt="Selected photo" />
        <textarea
          placeholder="Write a caption…"
          aria-label="Caption"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
        />
      </div>
      <div className="row publish">
        <button onClick={() => publish(true)}>Your story</button>
        <button onClick={() => publish(false)}>Share post</button>
      </div>
      <p className="note">Sample library · Visible only on this device</p>
      <div className="photo-grid picker">
        {library.map((f) => (
          <button aria-label={"Select " + f} aria-pressed={f === photo} key={f} onClick={() => setPhoto(f)}>
            <img src={pictures[f]} alt="" />
            {f === photo && <Check size={24} />}
          </button>
        ))}
      </div>
    </section>
  );
}
export function Reels() {
  const reels = posts.filter((p) => p.video);
  const [current, setCurrent] = useState(0);
  return (
    <div
      className="reels"
      onScroll={(e) => {
        const scroller = e.currentTarget;
        if (scroller.clientHeight)
          setCurrent(
            Math.max(0, Math.min(reels.length - 1, Math.round(scroller.scrollTop / scroller.clientHeight))),
          );
      }}
    >
      {reels.map((p, i) => (
        <Card key={p.id} post={p} clip playing={i === current} />
      ))}
    </div>
  );
}
