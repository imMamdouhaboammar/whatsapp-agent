import { Avatar } from '@lobehub/ui';
import { UserRound, UsersRound } from 'lucide-react';
import type { ChatSummary } from '../api/types';

export function ChatAvatar({chat,variant}: {chat:ChatSummary; variant:'chat'|'thread'}) {
  const size = variant==='chat'?40:36;
  const initial = chat.name.trim().match(/^\p{L}/u)?.[0];
  return <span className={'wa-avatar wa-avatar-'+variant} aria-hidden="true">
    {chat.avatarUrl?<Avatar avatar={chat.avatarUrl} alt="" size={size} shape="circle"/>:initial?initial.toLocaleUpperCase():chat.isGroup?<UsersRound size={20}/>:<UserRound size={20}/>}
  </span>;
}
