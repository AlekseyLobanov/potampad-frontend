import { mount } from 'svelte';
import History from './pages/History.svelte';
import './style.css';
import './editor-fonts.css';

mount(History, {
  target: document.getElementById('app')!,
  props: { standalone: true },
});
