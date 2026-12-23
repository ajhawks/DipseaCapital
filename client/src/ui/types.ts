/** Every UI variant renders the whole signed-in screen from these props (S3.8). */
export interface WorkspaceProps {
  userId: string;
  onSignOut: () => void;
}
