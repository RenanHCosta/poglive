import type { Participant } from '../../../shared/schemas/room';
import { Avatar } from '../common/Avatar';
import { Icon } from '../Icon';

const SHOWN_AVATARS = 4;

type Watcher = Pick<Participant, 'peerId' | 'displayName'>;

/**
 * Everyone watching `streamerId`, by what each person announces in their
 * presence. `self` is added from local state so it shows without waiting
 * for the host's next room update.
 */
export function watchersOf(
  participants: Participant[],
  streamerId: string,
  self: Watcher | null,
): Watcher[] {
  const others = participants.filter(
    (peer) =>
      peer.peerId !== streamerId &&
      peer.peerId !== self?.peerId &&
      peer.voice.connected &&
      peer.voice.watching.includes(streamerId),
  );
  return self ? [self, ...others] : others;
}

/** Eye with a count and the first few faces; the tooltip names everyone. */
export function Watchers({
  watchers,
  selfId,
}: {
  watchers: Watcher[];
  selfId: string;
}) {
  const names = watchers.map((peer) =>
    peer.peerId === selfId ? 'você' : peer.displayName,
  );
  const label = names.length
    ? `Assistindo: ${names.join(', ')}`
    : 'Ninguém está assistindo';
  return (
    <span
      className="viewer-count"
      role="img"
      aria-label={label}
      data-tooltip={label}
    >
      <Icon name="eye" size={16} />
      <span className="viewer-total">{watchers.length}</span>
      {watchers.length > 0 && (
        <span className="viewer-avatars">
          {watchers.slice(0, SHOWN_AVATARS).map((peer) => (
            <Avatar
              key={peer.peerId}
              peerId={peer.peerId}
              name={peer.displayName}
              size={20}
            />
          ))}
        </span>
      )}
    </span>
  );
}
