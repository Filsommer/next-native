// @radix-ui/react-dropdown-menu: menu.js.
import { dropdownMenuParts } from "./menu.js";
import { names, scope } from "./utils.js";

export const { Root, Trigger, Portal, Content, Arrow, Group, Label, Item, CheckboxItem, RadioGroup, RadioItem, ItemIndicator, Separator, Sub, SubTrigger, SubContent,
  DropdownMenu, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuArrow, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuItemIndicator, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } = names("DropdownMenu", dropdownMenuParts);
export const createDropdownMenuScope = scope();
