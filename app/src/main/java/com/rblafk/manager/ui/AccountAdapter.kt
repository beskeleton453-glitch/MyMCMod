package com.rblafk.manager.ui

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.rblafk.manager.R
import com.rblafk.manager.data.RobloxAccount
import com.rblafk.manager.databinding.ItemAccountBinding

class AccountAdapter(
    private var items: List<RobloxAccount>,
    private val onToggleEnabled: (RobloxAccount, Boolean) -> Unit,
    private val onLaunch: (RobloxAccount) -> Unit,
    private val onCheck: (RobloxAccount) -> Unit,
    private val onEdit: (RobloxAccount) -> Unit,
    private val onDelete: (RobloxAccount) -> Unit
) : RecyclerView.Adapter<AccountAdapter.VH>() {

    inner class VH(val binding: ItemAccountBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val binding = ItemAccountBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return VH(binding)
    }

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        val ctx = holder.itemView.context
        with(holder.binding) {
            tvUsername.text = if (item.userId > 0L) "${item.username} (#${item.userId})" else item.username
            val placeText = item.placeId.ifBlank { "Mặc định" }
            tvAccountMeta.text = "Place ID: $placeText | Gói: ${item.packageName}"
            tvPresence.text = item.lastStatus

            val statusColor = when {
                item.lastStatus.contains("Đang trong game") -> R.color.accent_green
                item.lastStatus.contains("Online") -> R.color.accent_blue
                item.lastStatus.contains("Offline") -> R.color.accent_red
                else -> R.color.accent_orange
            }
            tvPresence.setTextColor(ContextCompat.getColor(ctx, statusColor))

            switchEnabled.setOnCheckedChangeListener(null)
            switchEnabled.isChecked = item.enabled
            switchEnabled.setOnCheckedChangeListener { _, checked -> onToggleEnabled(item, checked) }

            btnLaunch.setOnClickListener { onLaunch(item) }
            btnCheck.setOnClickListener { onCheck(item) }
            btnEdit.setOnClickListener { onEdit(item) }
            btnDelete.setOnClickListener { onDelete(item) }
        }
    }

    override fun getItemCount(): Int = items.size

    fun submitList(newItems: List<RobloxAccount>) {
        items = newItems
        notifyDataSetChanged()
    }
}
